import macro from 'vtk.js/Sources/macros';

const FEATURE = 'timestamp-query';

// A frame keeps its readback buffer until the mapped result is read, so the
// ring size bounds how many frames can wait for delivery at once.
const READBACK_RING_SIZE = 3;
const INITIAL_PASS_CAPACITY = 16;
const BYTES_PER_TIMESTAMP = 8;

// Render passes reach the frame that their command encoder records through
// this map, so no pass has to know about the timer.
const framesByCommandEncoder = new WeakMap();

/* eslint-disable no-bitwise */
/* eslint-disable no-undef */
function createResources(deviceHandle, passCapacity) {
  const size = passCapacity * 2 * BYTES_PER_TIMESTAMP;
  const readbacks = Array.from({ length: READBACK_RING_SIZE }, () =>
    deviceHandle.createBuffer({
      label: 'frameTimerReadback',
      size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    })
  );
  return {
    deviceHandle,
    passCapacity,
    querySet: deviceHandle.createQuerySet({
      label: 'frameTimerQueries',
      type: 'timestamp',
      count: passCapacity * 2,
    }),
    resolveBuffer: deviceHandle.createBuffer({
      label: 'frameTimerResolve',
      size,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    }),
    readbacks,
    idleReadbacks: [...readbacks],
  };
}
/* eslint-enable no-bitwise */
/* eslint-enable no-undef */

function destroyResources(resources) {
  resources.querySet.destroy();
  resources.resolveBuffer.destroy();
  resources.readbacks.forEach((buffer) => buffer.destroy());
}

const elapsedMs = (begin, end) => (end > begin ? Number(end - begin) / 1e6 : 0);

function toFrameTimes(frameId, labels, timestamps) {
  const passes = labels.map((label, i) => ({
    label,
    ms: elapsedMs(timestamps[2 * i], timestamps[2 * i + 1]),
  }));
  return {
    frameId,
    passes,
    totalMs: passes.reduce((sum, pass) => sum + pass.ms, 0),
  };
}

const nextPowerOfTwo = (value) => 2 ** Math.ceil(Math.log2(value));

/**
 * Get the `timestampWrites` to add to a render pass that begins on a command
 * encoder, or undefined when that encoder records no timed frame.
 */
export function getTimestampWrites(commandEncoder, label) {
  const frame = framesByCommandEncoder.get(commandEncoder);
  if (!frame) {
    return undefined;
  }
  frame.passCount += 1;
  if (frame.passCount > frame.resources.passCapacity) {
    return undefined;
  }
  const index = frame.labels.length * 2;
  frame.labels.push(label ?? 'renderPass');
  return {
    querySet: frame.resources.querySet,
    beginningOfPassWriteIndex: index,
    endOfPassWriteIndex: index + 1,
  };
}

// ----------------------------------------------------------------------------
// vtkWebGPUFrameTimer methods
// ----------------------------------------------------------------------------

function vtkWebGPUFrameTimer(publicAPI, model) {
  model.classHierarchy.push('vtkWebGPUFrameTimer');

  publicAPI.isSupported = () => !!model.device?.hasFeature(FEATURE);

  function releaseResources() {
    const resources = model.resources;
    model.resources = null;
    if (!resources) {
      return;
    }
    // Submitted frames that still wait for their readback are never
    // delivered. The frame being recorded is counted when it ends.
    const recording = model.frame?.resources === resources ? 1 : 0;
    model.droppedFrameCount +=
      READBACK_RING_SIZE - resources.idleReadbacks.length - recording;
    // A frame being recorded refers to the query set until it is submitted.
    if (model.frame?.resources === resources && model.device) {
      model.device.afterNextSubmit(() => destroyResources(resources));
    } else {
      destroyResources(resources);
    }
  }

  function currentResources() {
    const deviceHandle = model.device.getHandle();
    if (
      model.resources &&
      (model.resources.deviceHandle !== deviceHandle ||
        model.resources.passCapacity < model.passCapacity)
    ) {
      releaseResources();
    }
    if (!model.resources) {
      model.resources = createResources(deviceHandle, model.passCapacity);
    }
    return model.resources;
  }

  function deliver(frameTimes) {
    if (
      model.deleted ||
      frameTimes.frameId <= (model.latestFrameTimes?.frameId ?? 0)
    ) {
      return;
    }
    model.latestFrameTimes = frameTimes;
    publicAPI.invokeFrameTimes(frameTimes);
  }

  function readTimestamps(frame, size) {
    // Released resources destroy their buffers, so the mapping is gone.
    if (frame.resources !== model.resources) {
      return null;
    }
    const { readback } = frame;
    const timestamps = new BigUint64Array(
      readback.getMappedRange(0, size).slice(0)
    );
    readback.unmap();
    frame.resources.idleReadbacks.push(readback);
    return toFrameTimes(frame.id, frame.labels, timestamps);
  }

  function readBack(frame, size) {
    frame.readback
      /* eslint-disable-next-line no-undef */
      .mapAsync(GPUMapMode.READ, 0, size)
      .then(
        () => readTimestamps(frame, size),
        // Destroying the buffer or losing the device rejects the mapping.
        () => null
      )
      .then((frameTimes) => frameTimes && deliver(frameTimes));
  }

  function abandonFrame(frame) {
    model.droppedFrameCount += 1;
    if (frame.resources === model.resources) {
      frame.resources.idleReadbacks.push(frame.readback);
    }
  }

  publicAPI.beginFrame = () => {
    model.frameId += 1;
    if (model.frame) {
      abandonFrame(model.frame);
      model.frame = null;
    }
    if (!model.enabled || !publicAPI.isSupported()) {
      return;
    }
    const resources = currentResources();
    const readback = resources.idleReadbacks.pop();
    if (!readback) {
      model.droppedFrameCount += 1;
      return;
    }
    model.frame = {
      id: model.frameId,
      resources,
      readback,
      labels: [],
      passCount: 0,
    };
  };

  publicAPI.attachCommandEncoder = (commandEncoder) => {
    if (!model.frame) {
      return;
    }
    model.frame.labels = [];
    model.frame.passCount = 0;
    framesByCommandEncoder.set(commandEncoder, model.frame);
  };

  publicAPI.endFrame = (commandEncoder) => {
    const frame = model.frame;
    model.frame = null;
    if (!frame) {
      return;
    }
    const attached =
      !!commandEncoder && framesByCommandEncoder.get(commandEncoder) === frame;
    if (attached) {
      framesByCommandEncoder.delete(commandEncoder);
    }
    const overflowed = frame.passCount > frame.resources.passCapacity;
    if (overflowed) {
      model.passCapacity = Math.max(
        model.passCapacity,
        nextPowerOfTwo(frame.passCount)
      );
    }
    if (
      !attached ||
      overflowed ||
      frame.labels.length === 0 ||
      frame.resources !== model.resources
    ) {
      abandonFrame(frame);
      return;
    }
    const queryCount = frame.labels.length * 2;
    const size = queryCount * BYTES_PER_TIMESTAMP;
    commandEncoder.resolveQuerySet(
      frame.resources.querySet,
      0,
      queryCount,
      frame.resources.resolveBuffer,
      0
    );
    commandEncoder.copyBufferToBuffer(
      frame.resources.resolveBuffer,
      0,
      frame.readback,
      0,
      size
    );
    model.device.afterNextSubmit(() => readBack(frame, size));
  };

  publicAPI.setEnabled = (value) => {
    const enabled = !!value;
    if (model.enabled === enabled) {
      return false;
    }
    model.enabled = enabled;
    if (!enabled) {
      releaseResources();
    }
    publicAPI.modified();
    return true;
  };

  publicAPI.releaseGraphicsResources = () => {
    releaseResources();
  };

  publicAPI.delete = macro.chain(releaseResources, publicAPI.delete);
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

const DEFAULT_VALUES = {
  device: null,
  enabled: false,
  frameId: 0,
  droppedFrameCount: 0,
  latestFrameTimes: null,
};

// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);

  model.resources = null;
  model.frame = null;
  model.passCapacity = INITIAL_PASS_CAPACITY;

  macro.obj(publicAPI, model);
  macro.event(publicAPI, model, 'frameTimes');
  macro.setGet(publicAPI, model, ['device']);
  macro.get(publicAPI, model, [
    'enabled',
    'frameId',
    'droppedFrameCount',
    'latestFrameTimes',
  ]);

  vtkWebGPUFrameTimer(publicAPI, model);
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(extend, 'vtkWebGPUFrameTimer');

// ----------------------------------------------------------------------------

export default { newInstance, extend, getTimestampWrites };
