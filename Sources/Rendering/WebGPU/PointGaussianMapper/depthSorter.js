/* eslint-disable no-undef */

import vtkWebGPUBuffer from 'vtk.js/Sources/Rendering/WebGPU/Buffer';

import {
  BLOCK_SIZE,
  EXACT_PASSES,
  RADIX,
  code,
  passDigit,
} from './depthSortShaders';

const DEFAULT_SCRATCH_LIMIT = 64 * 1024 * 1024;
const pipelinesByDevice = new WeakMap();
const entries = ['gather', 'histogram', 'scanBlocks', 'scatter'];

// Validate resources before an invalid handle can reach the frame encoder.
// Error scopes are only used on setup, never for a routine camera update.
function checkedCreation(device, create, state, onSettled) {
  for (const filter of ['internal', 'out-of-memory', 'validation']) {
    device.pushErrorScope(filter);
  }
  try {
    return create();
  } finally {
    const checks = Array.from({ length: 3 }, () => device.popErrorScope());
    state.checked = Promise.allSettled(checks).then((results) => {
      const failed = results.find(
        ({ status, value }) => status === 'rejected' || value
      );
      const error = failed?.reason ?? failed?.value;
      state.error = failed ? error?.message || String(error) : null;
      state.ready = !failed;
      onSettled?.();
    });
  }
}

function getPipelines(device) {
  let shared = pipelinesByDevice.get(device);
  if (!shared) {
    shared = {};
    shared.pipelines = checkedCreation(
      device,
      () => {
        const module = device.createShaderModule({
          label: 'Gaussian distance sort',
          code,
        });

        return entries.map((entryPoint) =>
          device.createComputePipeline({
            label: `Gaussian sort: ${entryPoint}`,
            layout: 'auto',
            compute: { module, entryPoint },
          })
        );
      },
      shared
    );
    pipelinesByDevice.set(device, shared);
  }
  return shared;
}

function scratchSizes(count, rangeCount, pageCount, alignment) {
  return [
    count * 12, // two buffers of high word, low word and slot
    count * 12,
    count * 4, // draw order
    RADIX * (Math.ceil(count / BLOCK_SIZE) + 1) * 4,
    rangeCount * 8,
    pageCount * 32,
    112, // sort parameters
    EXACT_PASSES * alignment,
  ];
}

// Buffers sized by the splat count; the rest are fixed or per range/page.
const GROWABLE = 6;

export function createDepthSorter(vtkDevice, onSettled) {
  const device = vtkDevice.getHandle();
  const generation = vtkDevice.getGeneration();
  const { limits } = device;
  const alignment = limits.minUniformBufferOffsetAlignment;
  const storageLimit = Math.min(
    limits.maxBufferSize,
    limits.maxStorageBufferBindingSize
  );
  let shared = null;
  // Validated resources. They stay usable, including the order they last
  // wrote, until replacements pass validation.
  let resources = null;
  let pending = null;
  let failure = null;

  function destroy(resourcesToFree) {
    resourcesToFree?.buffers.forEach((buffer) => buffer.getHandle().destroy());
  }

  function release() {
    destroy(resources);
    if (pending !== resources) destroy(pending);
    resources = null;
    pending = null;
  }

  function fits(state, sizes, byteLimit) {
    return (
      state &&
      state.bytes <= byteLimit &&
      sizes.every((size, index) => size <= state.sizes[index])
    );
  }

  function prepare(count, rangeCount, pageCount, byteLimit) {
    if (!Number.isSafeInteger(byteLimit) || byteLimit < 0) {
      throw new Error(
        'Gaussian sort scratch budget must be a nonnegative integer.'
      );
    }
    if (failure || shared?.error) throw new Error(failure || shared.error);
    let sizes = scratchSizes(count, rangeCount, pageCount, alignment);
    let bytes = sizes.reduce((sum, size) => sum + size, 0);
    if (
      bytes > byteLimit ||
      sizes.slice(0, GROWABLE).some((size) => size > storageLimit) ||
      Math.ceil(count / BLOCK_SIZE) > limits.maxComputeWorkgroupsPerDimension ||
      limits.maxComputeInvocationsPerWorkgroup < BLOCK_SIZE ||
      limits.maxComputeWorkgroupSizeX < BLOCK_SIZE ||
      limits.maxStorageBuffersPerShaderStage < 4
    ) {
      throw new Error(
        'Gaussian sort exceeds the WebGPU limits or scratch budget.'
      );
    }
    if (!shared) {
      shared = getPipelines(device);
      if (!shared.ready && !shared.error) shared.checked.then(onSettled);
    }
    if (shared.error) throw new Error(shared.error);
    if (!shared.ready) return null;
    if (fits(resources, sizes, byteLimit)) return resources;
    if (fits(pending, sizes, byteLimit)) return null;
    // Keep headroom for small frontier changes when the budget allows it.
    const previous = resources ?? pending;
    if (previous) {
      const grown = sizes.map((size, index) => {
        const capacity = previous.sizes[index];
        if (index >= GROWABLE || size <= capacity) {
          return Math.max(size, capacity);
        }
        return Math.min(
          storageLimit,
          Math.max(size, Math.ceil((capacity * 1.5) / 4) * 4)
        );
      });
      const grownBytes = grown.reduce((sum, size) => sum + size, 0);
      if (grownBytes <= byteLimit) {
        sizes = grown;
        bytes = grownBytes;
      }
    }
    if (pending !== resources) destroy(pending);
    const names = [
      'gaussianKeysA',
      'gaussianKeysB',
      'gaussianDrawOrder',
      'gaussianBucketOffsets',
      'gaussianSortRanges',
      'gaussianSortTranslations',
      'gaussianSortParams',
      'gaussianSortDigits',
    ];
    const usages = [
      GPUBufferUsage.STORAGE,
      GPUBufferUsage.STORAGE,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      GPUBufferUsage.STORAGE,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      GPUBufferUsage.UNIFORM,
    ];
    const state = { sizes, bytes, buffers: [] };
    pending = state;
    checkedCreation(
      device,
      () => {
        for (let i = 0; i < sizes.length; i++) {
          const buffer = vtkWebGPUBuffer.newInstance({
            device: vtkDevice,
            label: names[i],
          });
          if (i === sizes.length - 1) {
            // Digit parameters per pass: shift, key word, and whether it is
            // last.
            const digits = new Uint32Array(sizes[i] / 4);
            for (let pass = 0; pass < EXACT_PASSES; pass++) {
              digits.set(
                [...passDigit(pass), pass === EXACT_PASSES - 1 ? 1 : 0],
                (pass * alignment) / 4
              );
            }
            buffer.createAndWrite(digits, usages[i]);
          } else {
            buffer.create(sizes[i], usages[i]);
          }
          state.buffers.push(buffer);
        }
      },
      state,
      () => {
        if (pending !== state) return;
        pending = null;
        if (state.error) {
          destroy(state);
          failure = state.error;
        } else {
          // The previous order was drawn by frames that are already
          // submitted; replacing it here precedes the next encode.
          destroy(resources);
          resources = state;
        }
        onSettled();
      }
    );
    return null;
  }

  // Bind groups over validated buffers and a validated pipeline layout are
  // used immediately; their creation is still checked for the record.
  function bindingsFor(state, tupleBuffer) {
    if (tupleBuffer === state.bindings?.tuples) return state.bindings;
    const [
      a,
      b,
      order,
      offsets,
      rangeBuffer,
      translationBuffer,
      params,
      digits,
    ] = state.buffers.map((buffer) => buffer.getHandle());
    const bindings = { tuples: tupleBuffer };
    const check = {};
    checkedCreation(
      device,
      () => {
        const [gather, histogram, scan, scatter] = shared.pipelines;
        const bind = (pipeline, list) =>
          device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: list.map(([binding, buffer, offset, size]) => ({
              binding,
              resource: { buffer, offset, size },
            })),
          });
        bindings.gather = bind(gather, [
          [0, params],
          [1, tupleBuffer],
          [2, rangeBuffer],
          [3, translationBuffer],
          [5, a],
        ]);
        bindings.scan = bind(scan, [
          [0, params],
          [6, offsets],
        ]);
        bindings.radix = Array.from({ length: EXACT_PASSES }, (_, i) => {
          const from = i % 2 ? b : a;
          const to = i % 2 ? a : b;
          const digit = [7, digits, i * alignment, 16];
          return [
            bind(histogram, [[0, params], [4, from], [6, offsets], digit]),
            bind(scatter, [
              [0, params],
              [4, from],
              [5, to],
              [6, offsets],
              digit,
              [8, order],
            ]),
          ];
        });
      },
      check,
      () => {
        if (check.error && state.bindings === bindings) {
          failure = check.error;
          onSettled();
        }
      }
    );
    state.bindings = bindings;
    state.ranges = null;
    return bindings;
  }

  // Prepare all resources without changing the mapper's current presentation.
  // A stream can retain a different sorter until this one passes validation.
  function prepareBindings(
    tupleBuffer,
    count,
    rangeCount,
    pageCount,
    maxScratchBytes
  ) {
    const state = prepare(count, rangeCount, pageCount, maxScratchBytes);
    if (!state?.ready) return null;
    bindingsFor(state, tupleBuffer);
    return state;
  }

  const parameters = new ArrayBuffer(112);
  const sizes = new Uint32Array(parameters, 0, 4);
  const rows = new Float32Array(parameters, 16);

  function encode(
    encoder,
    tupleBuffer,
    count,
    pageTuples,
    ranges,
    translations,
    matrix,
    anchorToEye,
    { maxScratchBytes = DEFAULT_SCRATCH_LIMIT } = {}
  ) {
    const rangeCount = ranges.length / 2;
    const blocks = Math.ceil(count / BLOCK_SIZE);
    const state = prepareBindings(
      tupleBuffer,
      count,
      rangeCount,
      translations.length / 8,
      maxScratchBytes
    );
    if (!state) return null;
    const rangeBuffer = state.buffers[4].getHandle();
    const translationBuffer = state.buffers[5].getHandle();
    const params = state.buffers[6].getHandle();

    if (state.ranges !== ranges) {
      device.queue.writeBuffer(rangeBuffer, 0, ranges);
      state.ranges = ranges;
    }
    device.queue.writeBuffer(translationBuffer, 0, translations);
    sizes.set([count, blocks, rangeCount, pageTuples]);
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 4; column++) {
        const index = row * 4 + column;
        const value = column === 3 ? anchorToEye[row] : matrix[index];
        rows[index] = value;
        rows[index + 12] = value - rows[index];
      }
    }
    device.queue.writeBuffer(params, 0, parameters);

    const [gather, histogram, scan, scatter] = shared.pipelines;
    const pass = encoder.beginComputePass({ label: 'Gaussian distance sort' });
    const dispatch = (pipeline, group, groups = blocks) => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(groups);
    };
    const bindings = state.bindings;
    dispatch(gather, bindings.gather);
    for (const [histogramGroup, scatterGroup] of bindings.radix) {
      dispatch(histogram, histogramGroup);
      dispatch(scan, bindings.scan, RADIX);
      dispatch(scatter, scatterGroup);
    }
    pass.end();
    return state.buffers[2];
  }

  return {
    getDevice: () => vtkDevice,
    getDeviceGeneration: () => generation,
    prepare(tupleBuffer, count, rangeCount, pageCount, maxScratchBytes) {
      return !!prepareBindings(
        tupleBuffer,
        count,
        rangeCount,
        pageCount,
        maxScratchBytes
      );
    },
    encode,
    release,
    getFailure: () => failure || shared?.error,
    getScratchBytes: () =>
      (resources?.bytes ?? 0) +
      (pending && pending !== resources ? pending.bytes : 0),
  };
}
