import { expect, it } from 'vitest';

import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';

// The value of each limit a browser lists, by name.
function listLimits(limits) {
  const values = {};
  Object.keys(Object.getPrototypeOf(limits)).forEach((name) => {
    if (typeof limits[name] === 'number') {
      values[name] = limits[name];
    }
  });
  return values;
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a device has every limit that its adapter offers',
  async () => {
    const configuration = vtkWebGPUConfiguration.newInstance();
    try {
      // Some browsers expose navigator.gpu but give headless tests no adapter.
      if (!(await configuration.initialize())) {
        return;
      }
      const offered = listLimits(configuration.getAdapter().limits);
      expect(Object.keys(offered).length).toBeGreaterThan(20);
      expect(listLimits(configuration.getDevice().limits)).toEqual(offered);
    } finally {
      configuration.finalize();
      configuration.delete();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a device has the WebGPU default for each limit the caller leaves out',
  async () => {
    const unconfigured = await (
      await navigator.gpu.requestAdapter()
    )?.requestDevice();
    if (!unconfigured) {
      return;
    }
    const defaults = listLimits(unconfigured.limits);
    unconfigured.destroy();

    const maxBindGroups = defaults.maxBindGroups;
    const configuration = vtkWebGPUConfiguration.newInstance({
      requiredLimits: { maxBindGroups },
    });
    try {
      expect(await configuration.initialize()).toBe(true);
      expect(listLimits(configuration.getDevice().limits)).toEqual(defaults);
    } finally {
      configuration.finalize();
      configuration.delete();
    }
  }
);
