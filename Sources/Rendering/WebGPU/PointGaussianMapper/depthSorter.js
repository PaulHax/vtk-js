/* eslint-disable no-undef */

import { vec3 } from 'gl-matrix';
import vtkWebGPUBuffer from 'vtk.js/Sources/Rendering/WebGPU/Buffer';
import { getStorageBufferLimit } from 'vtk.js/Sources/Rendering/WebGPU/Helpers/StorageArray';

import {
  BLOCK_SIZE,
  KeyMapping,
  MAX_PASSES,
  RADIX,
  code,
  itemBytes,
  passCount,
  passDigit,
} from './depthSortShaders';

const DEFAULT_SCRATCH_LIMIT = 64 * 1024 * 1024;
const PARAMETER_BYTES = 128;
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

function getPipelines(device, quantized) {
  let byVariant = pipelinesByDevice.get(device);
  if (!byVariant) {
    byVariant = new Map();
    pipelinesByDevice.set(device, byVariant);
  }
  let shared = byVariant.get(quantized);
  if (!shared) {
    shared = {};
    shared.pipelines = checkedCreation(
      device,
      () => {
        const module = device.createShaderModule({
          label: 'Gaussian distance sort',
          code: code(quantized),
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
    byVariant.set(quantized, shared);
  }
  return shared;
}

function validateKeyBits(keyBits) {
  if (keyBits !== undefined && keyBits !== 16 && keyBits !== 24) {
    throw new Error('Gaussian sort keyBits must be 16, 24 or undefined.');
  }
}

function scratchSizes(count, rangeCount, pageCount, alignment, keyBits) {
  const item = itemBytes(keyBits);
  return [
    count * item, // two buffers of keys and slots
    count * item,
    count * 4, // draw order
    RADIX * (Math.ceil(count / BLOCK_SIZE) + 1) * 4,
    rangeCount * 8,
    pageCount * 32,
    PARAMETER_BYTES,
    MAX_PASSES * alignment,
    4, // nearest squared distance
  ];
}

const sum = (values) => values.reduce((total, value) => total + value, 0);

// The first buffers grow with the splats, ranges and pages. The rest are fixed.
const GROWABLE = 6;

// Least headroom of these, because half of a table with one entry is too little
const MIN_HEADROOM_BYTES = 1024;

/**
 * Sort workspace bytes for a count of splats, compact ranges and pages.
 * keyBits selects quantized keys (16 or 24) or exact keys (undefined).
 */
export function getDepthSortScratchBytes(
  vtkDevice,
  count,
  rangeCount,
  pageCount,
  keyBits
) {
  validateKeyBits(keyBits);
  const alignment =
    vtkDevice.getHandle().limits.minUniformBufferOffsetAlignment;
  return sum(scratchSizes(count, rangeCount, pageCount, alignment, keyBits));
}

// The loss promise must not keep a discarded sorter alive.
function watchDeviceLoss(device, target) {
  device.lost?.then(() => target.deref()?.onLoss());
}

export function createDepthSorter(vtkDevice, onSettled) {
  const device = vtkDevice.getHandle();
  const generation = vtkDevice.getGeneration();
  const { limits } = device;
  const alignment = limits.minUniformBufferOffsetAlignment;
  const storageLimit = getStorageBufferLimit(vtkDevice);
  let shared = null;
  // At most two workspaces are live. `drawn` wrote the last returned order,
  // which callers may keep drawing until a newer workspace returns one.
  // `resources` is the newest validated workspace and `pending` awaits
  // validation; a validated workspace that never wrote an order is freed
  // before another is created.
  let drawn = null;
  let resources = null;
  let pending = null;
  // The last measured nearest distance, and the anchor from the eye at the sort
  // that it was measured for.
  let nearest = null;
  // The anchor from the eye at the last sort.
  let sortedAnchor = null;
  // Counts the times the nearest distance was forgotten, so that a readback
  // started before then is not taken for a current measurement.
  let nearestEpoch = 0;
  let readback = null;
  let readbackBusy = false;

  // Notify waiters directly. Validation can still succeed on a lost device.

  const sortStatus = {
    failure: null,
    onLoss() {
      sortStatus.failure ??= 'The device was lost during Gaussian sorting.';
      onSettled?.();
    },
  };
  const getFailure = () => sortStatus.failure ?? shared?.error;
  watchDeviceLoss(device, new WeakRef(sortStatus));

  function destroy(resourcesToFree) {
    resourcesToFree?.buffers.forEach((buffer) => buffer.getHandle().destroy());
  }

  const live = () =>
    [...new Set([drawn, resources, pending])].filter((state) => state);

  function release() {
    live().forEach(destroy);
    drawn = null;
    resources = null;
    pending = null;
    nearest = null;
    readback?.destroy();
    readback = null;
    readbackBusy = false;
  }

  function fits(state, sizes, byteLimit, keyBits) {
    return (
      state &&
      state.keyBits === keyBits &&
      state.bytes <= byteLimit &&
      sizes.every((size, index) => size <= state.sizes[index])
    );
  }

  function prepare(count, rangeCount, pageCount, byteLimit, keyBits) {
    if (!Number.isSafeInteger(byteLimit) || byteLimit < 0) {
      throw new Error(
        'Gaussian sort scratch budget must be a nonnegative integer.'
      );
    }
    validateKeyBits(keyBits);
    const quantized = keyBits !== undefined;
    const failure = getFailure();
    if (failure) throw new Error(failure);
    let sizes = scratchSizes(count, rangeCount, pageCount, alignment, keyBits);
    let bytes = sum(sizes);
    if (
      bytes > byteLimit ||
      sizes.slice(0, GROWABLE).some((size) => size > storageLimit) ||
      Math.ceil(count / BLOCK_SIZE) > limits.maxComputeWorkgroupsPerDimension ||
      limits.maxComputeInvocationsPerWorkgroup < BLOCK_SIZE ||
      limits.maxComputeWorkgroupSizeX < BLOCK_SIZE ||
      limits.maxStorageBuffersPerShaderStage < 6
    ) {
      throw new Error(
        'Gaussian sort exceeds the WebGPU limits or scratch budget.'
      );
    }
    if (shared?.quantized !== quantized) {
      shared = getPipelines(device, quantized);
      shared.quantized = quantized;
      if (!shared.ready && !shared.error) shared.checked.then(onSettled);
    }
    if (shared.error) throw new Error(shared.error);
    if (!shared.ready) return null;
    if (fits(resources, sizes, byteLimit, keyBits)) return resources;
    if (fits(pending, sizes, byteLimit, keyBits)) return null;
    // Keep headroom for small frontier changes, as much as the budget allows.
    // A count that grows in every frame would otherwise outgrow each workspace
    // before it is validated.
    const previous = pending ?? resources;
    if (previous && previous.keyBits === keyBits) {
      const headroom = sizes.map((size, index) => {
        const capacity = previous.sizes[index];
        const grown =
          index < GROWABLE && size > capacity
            ? Math.min(
                storageLimit,
                Math.max(capacity * 1.5, size + MIN_HEADROOM_BYTES)
              )
            : capacity;
        return Math.max(0, grown - size);
      });
      const share = Math.min(1, (byteLimit - bytes) / (sum(headroom) || 1));
      sizes = sizes.map(
        (size, index) => size + Math.floor((headroom[index] * share) / 4) * 4
      );
      bytes = sum(sizes);
    }
    destroy(pending);
    if (resources !== drawn) {
      destroy(resources);
      resources = drawn;
    }
    const names = [
      'gaussianKeysA',
      'gaussianKeysB',
      'gaussianDrawOrder',
      'gaussianBucketOffsets',
      'gaussianSortRanges',
      'gaussianSortTranslations',
      'gaussianSortParams',
      'gaussianSortDigits',
      'gaussianSortNearest',
    ];
    const usages = [
      GPUBufferUsage.STORAGE,
      GPUBufferUsage.STORAGE,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      GPUBufferUsage.STORAGE,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      GPUBufferUsage.STORAGE |
        GPUBufferUsage.COPY_DST |
        GPUBufferUsage.COPY_SRC,
    ];
    const state = { sizes, bytes, buffers: [], keyBits };
    pending = state;
    checkedCreation(
      device,
      () => {
        for (let i = 0; i < sizes.length; i++) {
          const buffer = vtkWebGPUBuffer.newInstance({
            device: vtkDevice,
            label: names[i],
          });
          buffer.create(sizes[i], usages[i]);
          state.buffers.push(buffer);
        }
      },
      state,
      () => {
        if (pending !== state) return;
        pending = null;
        if (state.error) {
          destroy(state);
          sortStatus.failure ??= state.error;
        } else {
          if (resources !== drawn) destroy(resources);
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
    const [a, b, order, offsets, rangeBuffer, translationBuffer, params] =
      state.buffers.map((buffer) => buffer.getHandle());
    const digits = state.buffers[7].getHandle();
    const nearestBuffer = state.buffers[8].getHandle();
    const passes = passCount(state.keyBits);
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
          [9, nearestBuffer],
        ]);
        bindings.scan = bind(scan, [
          [0, params],
          [6, offsets],
        ]);
        bindings.radix = Array.from({ length: passes }, (_, i) => {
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
        if (
          check.error &&
          (resources === state || drawn === state) &&
          state.bindings === bindings
        ) {
          sortStatus.failure ??= check.error;
          onSettled();
        }
      }
    );
    // Digit parameters per pass: shift, key word, and whether it is last.
    const digitValues = new Uint32Array((MAX_PASSES * alignment) / 4);
    for (let pass = 0; pass < passes; pass++) {
      digitValues.set(
        [...passDigit(state.keyBits, pass), pass === passes - 1 ? 1 : 0],
        (pass * alignment) / 4
      );
    }
    device.queue.writeBuffer(digits, 0, digitValues);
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
    maxScratchBytes,
    keyBits
  ) {
    const state = prepare(
      count,
      rangeCount,
      pageCount,
      maxScratchBytes,
      keyBits
    );
    if (!state) return null;
    bindingsFor(state, tupleBuffer);
    return state;
  }

  const parameters = new ArrayBuffer(PARAMETER_BYTES);
  const sizes = new Uint32Array(parameters, 0, 4);
  const rows = new Float32Array(parameters, 16, 24);
  const quantization = new Float32Array(parameters, 112, 4);
  const resetNearest = Uint32Array.of(0x7f800000);

  function mapNearest(state) {
    const anchor = sortedAnchor;
    readback ??= device.createBuffer({
      size: 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const target = readback;
    const epoch = nearestEpoch;
    readbackBusy = true;
    // Mapping must follow the frame's submission, which ends this task.
    queueMicrotask(() => {
      if (readback !== target) return;
      target.mapAsync(GPUMapMode.READ).then(
        () => {
          if (readback === target) {
            const squared = new Float32Array(target.getMappedRange())[0];
            if (epoch === nearestEpoch) {
              nearest = Number.isFinite(squared)
                ? { distance: Math.sqrt(squared), anchor }
                : null;
            }
            target.unmap();
            readbackBusy = false;
          }
        },
        () => {
          if (readback === target) readbackBusy = false;
        }
      );
    });
    return state.buffers[8].getHandle();
  }

  function encode(
    encoder,
    tupleBuffer,
    count,
    pageTuples,
    ranges,
    translations,
    matrix,
    anchorToEye,
    {
      maxScratchBytes = DEFAULT_SCRATCH_LIMIT,
      keyBits,
      keyMapping = 'log',
      distanceRange = null,
      readNearest = false,
      forgetNearest = false,
    } = {}
  ) {
    if (forgetNearest) {
      nearest = null;
      nearestEpoch++;
    }
    const rangeCount = ranges.length / 2;
    const blocks = Math.ceil(count / BLOCK_SIZE);
    const state = prepareBindings(
      tupleBuffer,
      count,
      rangeCount,
      translations.length / 8,
      maxScratchBytes,
      keyBits
    );
    if (!state) return null;
    sortedAnchor = Array.from(anchorToEye);
    const rangeBuffer = state.buffers[4].getHandle();
    const translationBuffer = state.buffers[5].getHandle();
    const params = state.buffers[6].getHandle();
    const nearestBuffer = state.buffers[8].getHandle();

    if (state.ranges !== ranges) {
      device.queue.writeBuffer(rangeBuffer, 0, ranges);
      state.ranges = ranges;
    }
    device.queue.writeBuffer(translationBuffer, 0, translations);
    if (readNearest) device.queue.writeBuffer(nearestBuffer, 0, resetNearest);
    const copyNearest = readNearest && !readbackBusy;
    sizes.set([count, blocks, rangeCount, pageTuples]);
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 4; column++) {
        const index = row * 4 + column;
        const value = column === 3 ? anchorToEye[row] : matrix[index];
        rows[index] = value;
        rows[index + 12] = value - rows[index];
      }
    }
    if (keyBits) {
      const [near, far] = distanceRange;
      const maxKey = 2 ** keyBits - 1;
      if (keyMapping === 'reciprocal') {
        quantization.set([
          -1 / near,
          maxKey / (1 / near - 1 / far),
          maxKey,
          KeyMapping.RECIPROCAL,
        ]);
      } else {
        quantization.set([
          Math.log(near),
          maxKey / Math.log(far / near),
          maxKey,
          KeyMapping.LOG,
        ]);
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
    if (copyNearest) {
      encoder.copyBufferToBuffer(mapNearest(state), 0, readback, 0, 4);
    }
    if (drawn !== state) destroy(drawn);
    drawn = state;
    return state.buffers[2];
  }

  return {
    getDevice: () => vtkDevice,
    getDeviceGeneration: () => generation,
    prepare(
      tupleBuffer,
      count,
      rangeCount,
      pageCount,
      maxScratchBytes,
      keyBits
    ) {
      return !!prepareBindings(
        tupleBuffer,
        count,
        rangeCount,
        pageCount,
        maxScratchBytes,
        keyBits
      );
    },
    encode,
    release,
    getFailure,
    getScratchBytes: () => sum(live().map((state) => state.bytes)),
    // A sort that starts while an earlier measurement is read back is not
    // measured itself. The nearest splat is closer to its eye by at most the
    // distance that the eye has moved since the measurement.
    getNearestDistance: () =>
      nearest &&
      Math.max(
        0,
        nearest.distance - vec3.distance(nearest.anchor, sortedAnchor)
      ),
  };
}
