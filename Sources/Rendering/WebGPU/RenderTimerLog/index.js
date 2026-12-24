import macro from 'vtk.js/Sources/macros';
import vtkRenderTimerLog from 'vtk.js/Sources/Rendering/Core/RenderTimerLog';

const { vtkWarningMacro } = macro;

const FEATURE = 'timestamp-query';
const BYTES_PER_PASS = 16;
// WebGPU allows 4096 queries in a query set, and a pass takes two.
const MAXIMUM_PASS_COUNT = 2048;
const UNNAMED_PASS = 'vtkWebGPURenderEncoder';

// A render encoder only sees the GPUCommandEncoder it begins on. This map
// leads from that encoder to the log that times its frame.
const passTimersByCommandEncoder = new WeakMap();

/**
 * Get the timestampWrites for a render pass that begins on commandEncoder, or
 * undefined when no render timer log times that encoder.
 */
export function getTimestampWrites(commandEncoder, name) {
  return passTimersByCommandEncoder.get(commandEncoder)?.(name);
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

function toEvents(nodes, timestamps) {
  const events = [];
  nodes.forEach((node) => {
    const children = toEvents(node.events, timestamps);
    if (node.queryIndex >= 0) {
      const startTime = Number(timestamps[node.queryIndex]);
      // WebGPU does not promise increasing timestamps.
      const endTime = Math.max(
        startTime,
        Number(timestamps[node.queryIndex + 1])
      );
      events.push({ name: node.name, startTime, endTime, events: children });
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

const newFrame = () => ({ events: [], openEvents: [], passCount: 0 });

// ----------------------------------------------------------------------------
// vtkWebGPURenderTimerLog methods
// ----------------------------------------------------------------------------

function vtkWebGPURenderTimerLog(publicAPI, model) {
  model.classHierarchy.push('vtkWebGPURenderTimerLog');

  publicAPI.isSupported = () => !!model.device?.hasFeature(FEATURE);

  const doLogging = () => model.loggingEnabled && publicAPI.isSupported();

  function addEvent(node) {
    const frame = model.currentFrame;
    const parent = frame.openEvents[frame.openEvents.length - 1];
    (parent ? parent.events : frame.events).push(node);
  }

  function timePass(name) {
    const frame = model.currentFrame;
    if (!doLogging() || !model.resources) {
      return undefined;
    }
    const pass = frame.passCount;
    frame.passCount += 1;
    if (pass >= MAXIMUM_PASS_COUNT) {
      return undefined;
    }
    const queryIndex = 2 * pass;
    addEvent({ name: name || UNNAMED_PASS, events: [], queryIndex });
    return {
      querySet: model.resources.querySet,
      beginningOfPassWriteIndex: queryIndex,
      endOfPassWriteIndex: queryIndex + 1,
    };
  }

  function checkPendingFrames() {
    while (model.pendingFrames.length) {
      const frame = model.pendingFrames[0];
      if (!frame.failed && !frame.result) {
        // Later frames are not ready either.
        break;
      }
      model.pendingFrames.shift();
      if (frame.result) {
        model.readyFrames.push(frame.result);
      }
    }
    while (
      model.frameLimit > 0 &&
      model.pendingFrames.length + model.readyFrames.length > model.frameLimit
    ) {
      if (model.readyFrames.length) {
        model.readyFrames.shift();
      } else {
        model.pendingFrames.shift().discarded = true;
      }
    }
  }

  function readBack(frame, size) {
    frame.readback
      // eslint-disable-next-line no-undef
      .mapAsync(GPUMapMode.READ, 0, size)
      .then(
        () => {
          const timestamps = new BigUint64Array(
            frame.readback.getMappedRange(0, size).slice(0)
          );
          frame.readback.unmap();
          frame.resources.idleReadbacks.push(frame.readback);
          if (!frame.discarded) {
            frame.result = { events: toEvents(frame.events, timestamps) };
          }
        },
        // Destroying the readback or losing the device rejects the mapping.
        () => {
          frame.failed = true;
        }
      );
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
    if (model.commandEncoder) {
      passTimersByCommandEncoder.delete(model.commandEncoder);
    }
    model.commandEncoder = commandEncoder;
    if (commandEncoder && doLogging()) {
      model.resources ??= createResources(model.device.getHandle());
      passTimersByCommandEncoder.set(commandEncoder, timePass);
    }
  };

  publicAPI.markStartEvent = (name) => {
    if (!doLogging()) {
      return;
    }
    const node = { name, events: [], queryIndex: -1 };
    addEvent(node);
    model.currentFrame.openEvents.push(node);
  };

  publicAPI.markEndEvent = () => {
    if (!doLogging()) {
      return;
    }
    if (!model.currentFrame.openEvents.pop()) {
      vtkWarningMacro('No open events to end.');
    }
  };

  publicAPI.markFrame = () => {
    const frame = model.currentFrame;
    const commandEncoder = model.commandEncoder;
    model.currentFrame = newFrame();
    publicAPI.setCommandEncoder(null);
    if (!doLogging() || !frame.events.length) {
      return;
    }
    frame.openEvents.forEach((node) => {
      vtkWarningMacro(
        `Event '${node.name}' was never ended. Ensure that all events have an end mark.`
      );
    });
    if (!frame.passCount || !commandEncoder) {
      return;
    }
    const resources = model.resources;
    if (frame.passCount > MAXIMUM_PASS_COUNT) {
      return;
    }
    const size = frame.passCount * BYTES_PER_PASS;
    const pending = {
      events: frame.events,
      resources,
      readback: getReadback(resources, size),
      result: null,
      failed: false,
      discarded: false,
    };
    commandEncoder.resolveQuerySet(
      resources.querySet,
      0,
      2 * frame.passCount,
      resources.resolveBuffer,
      0
    );
    commandEncoder.copyBufferToBuffer(
      resources.resolveBuffer,
      0,
      pending.readback,
      0,
      size
    );
    model.pendingFrames.push(pending);
    // A buffer that a pending command encoder copies to cannot be mapped.
    model.device.afterNextSubmit(() => readBack(pending, size));
    checkPendingFrames();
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
    publicAPI.setCommandEncoder(null);
    model.currentFrame = newFrame();
    model.pendingFrames.forEach((frame) => {
      frame.discarded = true;
    });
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

  model.commandEncoder = null;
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

export default { newInstance, extend, getTimestampWrites };
