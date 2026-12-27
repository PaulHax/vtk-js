import { expect, it } from 'vitest';

import vtkWebGPUDevice from 'vtk.js/Sources/Rendering/WebGPU/Device';

it('the state of a WebGPU device has no live pipelines', () => {
  const device = vtkWebGPUDevice.newInstance({ pipelines: {} });
  const pipeline = { initialize: () => {} };
  device.createPipeline('hash', pipeline);

  expect(device.getPipeline('hash')).toBe(pipeline);
  expect(device.getState()).not.toHaveProperty('pipelines');
});
