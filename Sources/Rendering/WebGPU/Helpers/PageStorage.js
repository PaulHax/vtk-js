import macro from 'vtk.js/Sources/macros';
import vtkWebGPUBuffer from 'vtk.js/Sources/Rendering/WebGPU/Buffer';

export function requireCount(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return value;
}

/**
 * Adds fixed-size tuple pages in one WebGPU storage buffer to a vtk object.
 * The layout declares the bytes per tuple, the typed array types writeTuples
 * accepts, and the subject used in error messages. The caller pushes its own
 * class name onto the hierarchy.
 */
export function extendPageStorage(publicAPI, model, initialValues, layout) {
  const { tupleBytes, arrayTypes, subject, tupleError } = layout;
  Object.assign(
    model,
    {
      pageTupleCount: 65536,
      pageCount: 1,
      label: layout.label,
      device: null,
    },
    initialValues
  );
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

  let allocated = new Uint8Array(model.pageCount);
  let origins = new Float64Array(model.pageCount * 3);
  let buffer = null;
  let contentsRevision = 0;

  const pageBytes = model.pageTupleCount * tupleBytes;

  function requirePage(page) {
    if (!Number.isInteger(page) || page < 0 || page >= model.pageCount) {
      throw new Error(`Page ${page} is outside the storage.`);
    }
    return page;
  }

  function bufferLimit(device) {
    const { limits } = device.getHandle();
    return Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize);
  }

  function createBuffer(device) {
    const next = vtkWebGPUBuffer.newInstance({ device, label: model.label });
    /* eslint-disable no-undef */
    next.create(
      publicAPI.getByteLength(),
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
    );
    /* eslint-enable no-undef */
    return next;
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
    if (publicAPI.getByteLength() > bufferLimit(device)) {
      throw new Error(
        `${subject} page storage exceeds the WebGPU buffer limit.`
      );
    }
    buffer = createBuffer(device);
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
      throw new Error(`${subject} page storage has no device.`);
    }
    if (
      !arrayTypes.some((type) => tuples instanceof type) ||
      tuples.byteLength % tupleBytes
    ) {
      throw new Error(tupleError);
    }
    const count = tuples.byteLength / tupleBytes;
    if (
      !Number.isInteger(firstTuple) ||
      firstTuple < 0 ||
      firstTuple + count > model.pageTupleCount
    ) {
      throw new Error(`${subject} tuples must fit inside their page.`);
    }
    const byteOffset = page * pageBytes + firstTuple * tupleBytes;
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
      throw new Error(`${subject} page storage cannot shrink.`);
    }
    if (pageCount === model.pageCount) return false;
    const previousBytes = publicAPI.getByteLength();
    if (buffer && pageCount * pageBytes > bufferLimit(model.device)) {
      throw new Error(
        `${subject} page storage exceeds the WebGPU buffer limit.`
      );
    }
    const nextAllocated = new Uint8Array(pageCount);
    nextAllocated.set(allocated);
    const nextOrigins = new Float64Array(pageCount * 3);
    nextOrigins.set(origins);
    allocated = nextAllocated;
    origins = nextOrigins;
    model.pageCount = pageCount;
    if (buffer) {
      const next = createBuffer(model.device);
      const device = model.device.getHandle();
      const encoder = device.createCommandEncoder({
        label: `${subject} page storage growth`,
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

export default { extendPageStorage, requireCount };
