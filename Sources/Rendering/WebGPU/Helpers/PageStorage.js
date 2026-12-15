import macro from 'vtk.js/Sources/macros';
import vtkWebGPUBuffer from 'vtk.js/Sources/Rendering/WebGPU/Buffer';

export function requireCount(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return value;
}

/**
 * The layout controls tuple size and input types. An optional second
 * buffer follows the same slots and generation. The caller chooses which
 * plane operations to expose.
 */
export function extendPageStorage(publicAPI, model, initialValues, layout) {
  const { subject, plane } = layout;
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

  const primaryPageBytes = model.pageTupleCount * layout.tupleBytes;
  const planeBytesPerPage = model.pageTupleCount * (plane?.tupleBytes ?? 0);
  let surfaceBuffer = null;

  function requirePage(page) {
    if (!Number.isInteger(page) || page < 0 || page >= model.pageCount) {
      throw new Error(`Page index ${page} is out of range.`);
    }
    return page;
  }

  function checkBufferLimits(device, pageCount) {
    const { maxBufferSize, maxStorageBufferBindingSize } =
      device.getHandle().limits;
    const limit = Math.min(maxBufferSize, maxStorageBufferBindingSize);
    if (pageCount * Math.max(primaryPageBytes, planeBytesPerPage) > limit) {
      throw new Error(
        `${subject} page storage exceeds the WebGPU buffer limit.`
      );
    }
  }

  function resizeBuffers(device, pageCount) {
    const encoder =
      buffer &&
      device.getHandle().createCommandEncoder({
        label: `${subject} page storage growth`,
      });

    function allocate(previous, label, bytesPerPage) {
      const next = vtkWebGPUBuffer.newInstance({ device, label });
      next.create(
        bytesPerPage * pageCount,
        GPUBufferUsage.STORAGE |
          GPUBufferUsage.COPY_DST |
          GPUBufferUsage.COPY_SRC
      );
      encoder?.copyBufferToBuffer(
        previous.getHandle(),
        0,
        next.getHandle(),
        0,
        model.pageCount * bytesPerPage
      );
      return next;
    }

    const next = allocate(buffer, model.label, primaryPageBytes);
    const nextPlaneBuffer = plane
      ? allocate(surfaceBuffer, plane.label, planeBytesPerPage)
      : null;
    if (encoder) {
      device.getHandle().queue.submit([encoder.finish()]);
      buffer.getHandle().destroy();
      surfaceBuffer?.getHandle().destroy();
    }
    buffer = next;
    surfaceBuffer = nextPlaneBuffer;
    contentsRevision++;
  }

  publicAPI.getPageByteLength = () => primaryPageBytes;
  publicAPI.getByteLength = () => primaryPageBytes * model.pageCount;
  publicAPI.getSlotCount = () => model.pageTupleCount * model.pageCount;
  publicAPI.getAllocatedPageCount = () =>
    allocated.reduce((count, used) => count + used, 0);
  publicAPI.isPageAllocated = (page) =>
    Number.isInteger(page) && allocated[page] === 1;

  // The lowest free page, so allocation is deterministic.
  publicAPI.allocatePage = () => {
    const page = allocated.indexOf(0);
    if (page < 0) return null;
    layout.resetPage?.(page);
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
    checkBufferLimits(device, model.pageCount);
    publicAPI.releaseGraphicsResources();
    resizeBuffers(device, model.pageCount);
    model.device = device;
    model.generation++;
    publicAPI.modified();
    return model.generation;
  };

  function uploadTuples(target, format, page, firstTuple, tuples) {
    const { tupleBytes, arrayTypes, tupleError } = format;
    requirePage(page);
    if (!allocated[page]) {
      throw new Error(`Page ${page} is not allocated.`);
    }
    if (!target) {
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
    const byteOffset = (page * model.pageTupleCount + firstTuple) * tupleBytes;
    model.device
      .getHandle()
      .queue.writeBuffer(
        target.getHandle(),
        byteOffset,
        tuples.buffer,
        tuples.byteOffset,
        tuples.byteLength
      );
    return tuples.byteLength;
  }

  publicAPI.writeTuples = (pointPage, tupleStart, pointTuples) => {
    const written = uploadTuples(
      buffer,
      layout,
      pointPage,
      tupleStart,
      pointTuples
    );
    contentsRevision++;
    return written;
  };

  // Keep slot numbers stable across growth to preserve the sort.
  publicAPI.grow = (pageCount) => {
    requireCount(pageCount, 'pageCount');
    if (pageCount < model.pageCount) {
      throw new Error(`${subject} page storage cannot shrink.`);
    }
    if (pageCount === model.pageCount) return false;
    if (buffer) checkBufferLimits(model.device, pageCount);
    const nextAllocated = new Uint8Array(pageCount);
    nextAllocated.set(allocated);
    const nextOrigins = new Float64Array(pageCount * 3);
    nextOrigins.set(origins);
    if (buffer) resizeBuffers(model.device, pageCount);
    layout.growPages?.(pageCount);
    allocated = nextAllocated;
    origins = nextOrigins;
    model.pageCount = pageCount;
    publicAPI.modified();
    return true;
  };

  // Page contents are lost; allocations and origins stay. The next attached
  // device starts a new generation of zeroed pages.
  publicAPI.releaseGraphicsResources = () => {
    if (!buffer) return;
    buffer.getHandle().destroy();
    buffer = null;
    surfaceBuffer?.getHandle().destroy();
    surfaceBuffer = null;
    model.device = null;
    publicAPI.modified();
  };

  publicAPI.delete = macro.chain(
    publicAPI.releaseGraphicsResources,
    publicAPI.delete
  );

  return {
    getPlaneBuffer: () => surfaceBuffer,
    getPlanePageByteLength: () => planeBytesPerPage,
    // Only writes to the primary buffer invalidate depth order.
    writePlaneTuples: (page, firstTuple, tuples) => {
      if (!plane) throw new Error('This storage has no coefficient plane.');
      return uploadTuples(surfaceBuffer, plane, page, firstTuple, tuples);
    },
  };
}

export default { extendPageStorage, requireCount };
