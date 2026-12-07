import macro from 'vtk.js/Sources/macros';
import vtkRenderTimerLog from 'vtk.js/Sources/Rendering/Core/RenderTimerLog';

const { vtkWarningMacro } = macro;

const FEATURE = 'timestamp-query';
const BYTES_PER_PASS = 16;
// WebGPU allows 4096 queries in a query set, and a pass takes two.
const MAXIMUM_PASS_COUNT = 2048;
const UNNAMED_PASS = 'vtkWebGPURenderEncoder';

// A render encoder and the device only see the GPUCommandEncoder. This map
// leads from it to the functions that time its passes.
const passTimersByCommandEncoder = new WeakMap();

/**
 * Get the timestampWrites for a render pass that begins on commandEncoder, or
 * undefined when no render timer log times that pass.
 */
export function getTimestampWrites(commandEncoder, name) {
  return passTimersByCommandEncoder.get(commandEncoder)?.timePass(name);
}

/**
 * Add the commands that read back the times of the passes on commandEncoder.
 * The device calls this right before it submits the encoder.
 */
export function resolveTimestamps(commandEncoder) {
  passTimersByCommandEncoder.get(commandEncoder)?.resolve();
}

/* eslint-disable no-bitwise */
/* eslint-disable no-undef */
function createResources(deviceHandle) {
  return {
    deviceHandle,
    querySet: deviceHandle.createQuerySet({
      label: 'renderTimerLogQueries',
      type: 'timestamp',
      count: 2 * MAXIMUM_PASS_COUNT,
    }),
    resolveBuffer: deviceHandle.createBuffer({
      label: 'renderTimerLogResolve',
      size: MAXIMUM_PASS_COUNT * BYTES_PER_PASS,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    }),
    readbacks: [],
    idleReadbacks: [],
  };
}

function getReadback(resources, size) {
  const idle = resources.idleReadbacks.pop();
  if (idle?.size >= size) {
    return idle;
  }
  idle?.destroy();
  const readback = resources.deviceHandle.createBuffer({
    label: 'renderTimerLogReadback',
    size,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  resources.readbacks.push(readback);
  return readback;
}
/* eslint-enable no-bitwise */
/* eslint-enable no-undef */

// Submitted work that refers to these resources still completes after
// destroy().
function destroyResources(resources) {
  resources.querySet.destroy();
  resources.resolveBuffer.destroy();
  resources.readbacks.forEach((buffer) => buffer.destroy());
}

// Leaves out the passes without times and the events without passes.
function toEvents(nodes) {
  const events = [];
  nodes.forEach((node) => {
    const children = toEvents(node.events);
    if (node.startTime !== undefined) {
      events.push(node);
    } else if (children.length) {
      // Only render passes write timestamps, so an event spans the passes
      // that it contains.
      events.push({
        name: node.name,
        startTime: Math.min(...children.map((event) => event.startTime)),
        endTime: Math.max(...children.map((event) => event.endTime)),
        events: children,
      });
    }
  });
  return events;
}

const newFrame = () => ({
  events: [],
  openEvents: [],
  // The submitted command encoders with passes in the frame, and those of
  // them whose timestamps have arrived.
  submitCount: 0,
  readCount: 0,
});

// ----------------------------------------------------------------------------
// vtkWebGPURenderTimerLog methods
// ----------------------------------------------------------------------------

function vtkWebGPURenderTimerLog(publicAPI, model) {
  model.classHierarchy.push('vtkWebGPURenderTimerLog');

  publicAPI.isSupported = () => !!model.device?.hasFeature(FEATURE);

  const doLogging = () => model.loggingEnabled && publicAPI.isSupported();

  function addEvent(name) {
    const frame = model.currentFrame;
    const parent = frame.openEvents[frame.openEvents.length - 1];
    const node = { name, events: [] };
    (parent ? parent.events : frame.events).push(node);
    return node;
  }

  async function readBack(resources, readback, size, passes) {
    try {
      // eslint-disable-next-line no-undef
      await readback.mapAsync(GPUMapMode.READ, 0, size);
    } catch {
      // Destroying the readback or losing the device rejects the mapping.
      return;
    }
    if (readback.mapState !== 'mapped') {
      // It was destroyed after the mapping resolved.
      return;
    }
    const timestamps = new BigUint64Array(readback.getMappedRange(0, size));
    passes.forEach((pass, index) => {
      pass.startTime = Number(timestamps[2 * index]);
      // WebGPU does not promise increasing timestamps.
      pass.endTime = Math.max(
        pass.startTime,
        Number(timestamps[2 * index + 1])
      );
    });
    readback.unmap();
    resources.idleReadbacks.push(readback);
  }

  // Command encoders can share the queries, because the GPU resolves those of
  // one before it runs the passes of the next.
  function createPassTimer(commandEncoder, resources) {
    const passes = [];

    function timePass(name) {
      // Picks begin their pass outside an event. They come with every mouse
      // move and would crowd the renders out of the log.
      if (
        !model.currentFrame.openEvents.length ||
        passes.length === MAXIMUM_PASS_COUNT
      ) {
        return undefined;
      }
      const queryIndex = 2 * passes.length;
      passes.push(addEvent(name || UNNAMED_PASS));
      return {
        querySet: resources.querySet,
        beginningOfPassWriteIndex: queryIndex,
        endOfPassWriteIndex: queryIndex + 1,
      };
    }

    function resolve() {
      if (!passes.length) {
        return;
      }
      const { querySet, resolveBuffer } = resources;
      const size = passes.length * BYTES_PER_PASS;
      const readback = getReadback(resources, size);
      commandEncoder.resolveQuerySet(
        querySet,
        0,
        2 * passes.length,
        resolveBuffer,
        0
      );
      commandEncoder.copyBufferToBuffer(resolveBuffer, 0, readback, 0, size);
      const frame = model.currentFrame;
      frame.submitCount += 1;
      // A buffer that a pending command encoder copies to cannot be mapped.
      model.device.afterNextSubmit(() => {
        readBack(resources, readback, size, passes).then(() => {
          frame.readCount += 1;
        });
      });
    }

    return { timePass, resolve };
  }

  function checkPendingFrames() {
    while (model.pendingFrames.length) {
      const frame = model.pendingFrames[0];
      if (frame.readCount < frame.submitCount) {
        // Later frames are not ready either.
        break;
      }
      model.pendingFrames.shift();
      const events = toEvents(frame.events);
      if (events.length) {
        model.readyFrames.push({ events });
      }
    }
    while (
      model.frameLimit > 0 &&
      model.pendingFrames.length + model.readyFrames.length > model.frameLimit
    ) {
      if (model.readyFrames.length) {
        model.readyFrames.shift();
      } else {
        model.pendingFrames.shift();
      }
    }
  }

  publicAPI.setDevice = (device) => {
    if (model.device === device) {
      return false;
    }
    publicAPI.releaseGraphicsResources();
    model.device = device;
    publicAPI.modified();
    return true;
  };

  publicAPI.setCommandEncoder = (commandEncoder) => {
    if (doLogging()) {
      model.resources ??= createResources(model.device.getHandle());
      passTimersByCommandEncoder.set(
        commandEncoder,
        createPassTimer(commandEncoder, model.resources)
      );
    }
  };

  publicAPI.markStartEvent = (name) => {
    if (doLogging()) {
      model.currentFrame.openEvents.push(addEvent(name));
    }
  };

  publicAPI.markEndEvent = () => {
    // An event can end after logging was disabled.
    if (!model.currentFrame.openEvents.pop() && doLogging()) {
      vtkWarningMacro('No open events to end.');
    }
  };

  publicAPI.markFrame = () => {
    const frame = model.currentFrame;
    if (!frame.events.length) {
      return;
    }
    model.currentFrame = newFrame();
    frame.openEvents.forEach((node) => {
      vtkWarningMacro(
        `Event '${node.name}' was never ended. Ensure that all events have an end mark.`
      );
    });
    // Passes that were not submitted, such as those of a render that threw,
    // have no times.
    if (frame.submitCount) {
      model.pendingFrames.push(frame);
      checkPendingFrames();
    }
  };

  publicAPI.frameReady = () => {
    if (!doLogging()) {
      return false;
    }
    checkPendingFrames();
    return model.readyFrames.length > 0;
  };

  publicAPI.popFirstReadyFrame = () => {
    if (!doLogging() || !model.readyFrames.length) {
      return { events: [] };
    }
    return model.readyFrames.shift();
  };

  publicAPI.releaseGraphicsResources = () => {
    model.currentFrame = newFrame();
    model.pendingFrames = [];
    if (model.resources) {
      destroyResources(model.resources);
      model.resources = null;
    }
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
  device: null,
};

// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);

  vtkRenderTimerLog.extend(publicAPI, model, initialValues);

  model.currentFrame = newFrame();
  model.pendingFrames = [];
  model.readyFrames = [];
  model.resources = null;

  macro.get(publicAPI, model, ['device']);

  vtkWebGPURenderTimerLog(publicAPI, model);
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(extend, 'vtkWebGPURenderTimerLog');

// ----------------------------------------------------------------------------

export default {
  newInstance,
  extend,
  getTimestampWrites,
  resolveTimestamps,
};
