import macro from 'vtk.js/Sources/macros';

// ----------------------------------------------------------------------------
// Static API
// ----------------------------------------------------------------------------

export function getElapsedTimeNanoseconds(event) {
  return event.endTime - event.startTime;
}

export function getElapsedTimeMilliseconds(event) {
  return getElapsedTimeNanoseconds(event) * 1e-6;
}

export function getElapsedTimeSeconds(event) {
  return getElapsedTimeNanoseconds(event) * 1e-9;
}

export const STATIC = {
  getElapsedTimeNanoseconds,
  getElapsedTimeMilliseconds,
  getElapsedTimeSeconds,
};

// ----------------------------------------------------------------------------
// vtkRenderTimerLog methods
// ----------------------------------------------------------------------------

// The base class times nothing. A rendering backend that can time GPU work
// overrides isSupported() and the methods that record and return frames.
function vtkRenderTimerLog(publicAPI, model) {
  model.classHierarchy.push('vtkRenderTimerLog');

  publicAPI.isSupported = () => false;

  publicAPI.markFrame = () => {};

  publicAPI.markStartEvent = () => {};

  publicAPI.markEndEvent = () => {};

  publicAPI.startScopedEvent = (name) => {
    publicAPI.markStartEvent(name);
    let running = true;
    return {
      stop: () => {
        if (running) {
          running = false;
          publicAPI.markEndEvent();
        }
      },
    };
  };

  publicAPI.frameReady = () => false;

  publicAPI.popFirstReadyFrame = () => ({ events: [] });

  publicAPI.releaseGraphicsResources = () => {};
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

const DEFAULT_VALUES = {
  loggingEnabled: false,
  frameLimit: 32,
};

// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);

  macro.obj(publicAPI, model);
  macro.setGet(publicAPI, model, ['loggingEnabled', 'frameLimit']);

  vtkRenderTimerLog(publicAPI, model);
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(extend, 'vtkRenderTimerLog');

// ----------------------------------------------------------------------------

export default { newInstance, extend, ...STATIC };
