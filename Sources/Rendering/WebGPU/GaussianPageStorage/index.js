import macro from 'vtk.js/Sources/macros';
import vtkWebGPUBuffer from 'vtk.js/Sources/Rendering/WebGPU/Buffer';

// Floats per Gaussian tuple: position and opacity, scale, rotation
// quaternion (w, x, y, z), and RGBA colour.
export const TUPLE_FLOATS = 16;
export const TUPLE_BYTES = TUPLE_FLOATS * Float32Array.BYTES_PER_ELEMENT;

function requireCount(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return value;
}

/**
 * Packs tuples in the storage layout from flat per-point arrays. Positions are
 * page-local xyz. Missing scales default to 1, rotations to identity, colors
 * to opaque white and opacities to 1. Colors are linear RGBA in 0..1; their
 * alpha is unused because the opacity replaces it.
 */
export function packGaussianTuples({
  count,
  positions,
  opacities,
  scales,
  rotations,
  colors,
}) {
  const data = new Float32Array(count * TUPLE_FLOATS);
  for (let id = 0; id < count; id++) {
    const offset = id * TUPLE_FLOATS;
    data[offset] = positions[id * 3];
    data[offset + 1] = positions[id * 3 + 1];
    data[offset + 2] = positions[id * 3 + 2];
    data[offset + 3] = opacities ? opacities[id] : 1;
    for (let axis = 0; axis < 3; axis++) {
      data[offset + 4 + axis] = scales ? scales[id * 3 + axis] : 1;
    }
    data[offset + 8] = rotations ? rotations[id * 4] : 1;
    data[offset + 9] = rotations ? rotations[id * 4 + 1] : 0;
    data[offset + 10] = rotations ? rotations[id * 4 + 2] : 0;
    data[offset + 11] = rotations ? rotations[id * 4 + 3] : 0;
    for (let channel = 0; channel < 4; channel++) {
      data[offset + 12 + channel] = colors ? colors[id * 4 + channel] : 1;
    }
  }
  return data;
}

// ----------------------------------------------------------------------------
// vtkWebGPUGaussianPageStorage methods
// ----------------------------------------------------------------------------

function vtkWebGPUGaussianPageStorage(publicAPI, model) {
  model.classHierarchy.push('vtkWebGPUGaussianPageStorage');

  let allocated = new Uint8Array(model.pageCount);
  let origins = new Float64Array(model.pageCount * 3);
  let buffer = null;
  let contentsRevision = 0;

  const pageBytes = model.pageTupleCount * TUPLE_BYTES;

  function requirePage(page) {
    if (!Number.isInteger(page) || page < 0 || page >= model.pageCount) {
      throw new Error(`Page ${page} is outside the storage.`);
    }
    return page;
  }

  publicAPI.getPageByteLength = () => pageBytes;
  publicAPI.getByteLength = () => pageBytes * model.pageCount;
  publicAPI.getSlotCount = () => model.pageTupleCount * model.pageCount;
  publicAPI.getAllocatedPageCount = () =>
    allocated.reduce((count, used) => count + used, 0);
  publicAPI.isPageAllocated = (page) =>
    Number.isInteger(page) && allocated[page] === 1;

  // The lowest free page, so allocation is deterministic.
  publicAPI.allocatePage = () => {
    const page = allocated.indexOf(0);
    if (page < 0) return null;
    allocated[page] = 1;
    origins.fill(0, page * 3, page * 3 + 3);
    publicAPI.modified();
    return page;
  };

  publicAPI.releasePage = (page) => {
    requirePage(page);
    if (!allocated[page]) return false;
    allocated[page] = 0;
    publicAPI.modified();
    return true;
  };

  publicAPI.setPageOrigin = (page, origin) => {
    requirePage(page);
    if (origin.length !== 3 || !origin.every(Number.isFinite)) {
      throw new Error('A page origin requires three finite coordinates.');
    }
    origins.set(origin, page * 3);
    contentsRevision++;
  };

  publicAPI.getPageOrigin = (page) => {
    requirePage(page);
    return Array.from(origins.subarray(page * 3, page * 3 + 3));
  };

  publicAPI.getPageOriginsByReference = () => origins;
  publicAPI.getAllocationByReference = () => allocated;

  publicAPI.getBuffer = () => buffer;
  publicAPI.getContentsRevision = () => contentsRevision;

  publicAPI.attachDevice = (device) => {
    if (device === model.device && buffer) return model.generation;
    publicAPI.releaseGraphicsResources();
    const limits = device.getHandle().limits;
    const limit = Math.min(
      limits.maxBufferSize,
      limits.maxStorageBufferBindingSize
    );
    if (publicAPI.getByteLength() > limit) {
      throw new Error('Gaussian page storage exceeds the WebGPU buffer limit.');
    }
    buffer = vtkWebGPUBuffer.newInstance({ device, label: model.label });
    /* eslint-disable no-undef */
    buffer.create(
      publicAPI.getByteLength(),
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
    );
    /* eslint-enable no-undef */
    model.device = device;
    model.generation++;
    contentsRevision++;
    publicAPI.modified();
    return model.generation;
  };

  publicAPI.writeTuples = (page, firstTuple, tuples) => {
    requirePage(page);
    if (!allocated[page]) {
      throw new Error(`Page ${page} is not allocated.`);
    }
    if (!buffer) {
      throw new Error('Gaussian page storage has no device.');
    }
    if (!(tuples instanceof Float32Array) || tuples.length % TUPLE_FLOATS) {
      throw new Error('Gaussian tuples require whole Float32 tuples.');
    }
    const count = tuples.length / TUPLE_FLOATS;
    if (
      !Number.isInteger(firstTuple) ||
      firstTuple < 0 ||
      firstTuple + count > model.pageTupleCount
    ) {
      throw new Error('Gaussian tuples must fit inside their page.');
    }
    const byteOffset = page * pageBytes + firstTuple * TUPLE_BYTES;
    model.device
      .getHandle()
      .queue.writeBuffer(
        buffer.getHandle(),
        byteOffset,
        tuples.buffer,
        tuples.byteOffset,
        tuples.byteLength
      );
    contentsRevision++;
    return tuples.byteLength;
  };

  // Adds pages at the end. Existing slots, allocations and origins keep their
  // numbers, and the GPU copies the existing pages into the larger buffer,
  // so orders and ranges over the old pages stay valid and nothing is
  // uploaded from the CPU. The generation is unchanged.
  publicAPI.grow = (pageCount) => {
    requireCount(pageCount, 'pageCount');
    if (pageCount < model.pageCount) {
      throw new Error('Gaussian page storage cannot shrink.');
    }
    if (pageCount === model.pageCount) return false;
    const previousBytes = publicAPI.getByteLength();
    if (buffer) {
      const limits = model.device.getHandle().limits;
      if (
        pageCount * pageBytes >
        Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize)
      ) {
        throw new Error(
          'Gaussian page storage exceeds the WebGPU buffer limit.'
        );
      }
    }
    const nextAllocated = new Uint8Array(pageCount);
    nextAllocated.set(allocated);
    const nextOrigins = new Float64Array(pageCount * 3);
    nextOrigins.set(origins);
    allocated = nextAllocated;
    origins = nextOrigins;
    model.pageCount = pageCount;
    if (buffer) {
      const next = vtkWebGPUBuffer.newInstance({
        device: model.device,
        label: model.label,
      });
      /* eslint-disable no-undef */
      next.create(
        publicAPI.getByteLength(),
        GPUBufferUsage.STORAGE |
          GPUBufferUsage.COPY_DST |
          GPUBufferUsage.COPY_SRC
      );
      /* eslint-enable no-undef */
      const device = model.device.getHandle();
      const encoder = device.createCommandEncoder({
        label: 'Gaussian page storage growth',
      });
      encoder.copyBufferToBuffer(
        buffer.getHandle(),
        0,
        next.getHandle(),
        0,
        previousBytes
      );
      device.queue.submit([encoder.finish()]);
      // Submitted copies and draws finish before the old buffer is freed.
      buffer.getHandle().destroy();
      buffer = next;
      contentsRevision++;
    }
    publicAPI.modified();
    return true;
  };

  // Page contents are lost; allocations and origins stay. The next attached
  // device starts a new generation of zeroed pages.
  publicAPI.releaseGraphicsResources = () => {
    if (!buffer) return;
    buffer.getHandle().destroy();
    buffer = null;
    model.device = null;
    publicAPI.modified();
  };

  publicAPI.delete = macro.chain(
    publicAPI.releaseGraphicsResources,
    publicAPI.delete
  );
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

const DEFAULT_VALUES = {
  pageTupleCount: 65536,
  pageCount: 1,
  label: 'gaussianPages',
  device: null,
  generation: 0,
};

// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);
  requireCount(model.pageTupleCount, 'pageTupleCount');
  requireCount(model.pageCount, 'pageCount');
  // Each created buffer starts a generation, so zero never names live pages.
  model.generation = 0;

  macro.obj(publicAPI, model);
  macro.get(publicAPI, model, [
    'pageTupleCount',
    'pageCount',
    'label',
    'device',
    'generation',
  ]);

  vtkWebGPUGaussianPageStorage(publicAPI, model);
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(
  extend,
  'vtkWebGPUGaussianPageStorage'
);

// ----------------------------------------------------------------------------

export default { newInstance, extend, packGaussianTuples, TUPLE_BYTES };
