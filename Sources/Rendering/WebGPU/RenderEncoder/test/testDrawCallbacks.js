import { expect, it, vi } from 'vitest';

import * as macro from 'vtk.js/Sources/macros';
import vtkWebGPURenderEncoder from 'vtk.js/Sources/Rendering/WebGPU/RenderEncoder';

it('WebGPU render encoders of an application can begin a pass of their own', () => {
  const pass = { setPipeline: vi.fn(), end: vi.fn() };
  const newEncoder = macro.newInstance((publicAPI, model, initialValues) => {
    vtkWebGPURenderEncoder.extend(publicAPI, model, initialValues);
    publicAPI.begin = () => {
      model.drawCallbacks = [];
      model.handle = pass;
    };
  }, 'vtkWebGPUApplicationEncoder');
  const encoder = newEncoder();
  const pipeline = {
    getHandle: () => ({}),
    getPipelineDescription: () => ({ fragment: { targets: [] } }),
  };
  const draw = vi.fn();

  encoder.begin();
  encoder.registerDrawCallback(pipeline, draw);
  // The callbacks lead to live pipelines, which the state cannot contain.
  expect(encoder.getState()).not.toHaveProperty('drawCallbacks');
  encoder.end();
  expect(draw).toHaveBeenCalledExactlyOnceWith(encoder);
});
