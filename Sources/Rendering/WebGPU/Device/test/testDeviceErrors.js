import { it, expect, onTestFinished, vi } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import vtkWebGPUDevice from 'vtk.js/Sources/Rendering/WebGPU/Device';

it('vtkWebGPUDevice reports requests that it cannot answer', () => {
  const errors = [];
  macro.setLoggerFunction('error', (message) => errors.push(message));
  onTestFinished(() => macro.setLoggerFunction('error', console.error));
  vi.spyOn(console, 'trace').mockImplementation(() => {});

  const device = vtkWebGPUDevice.newInstance();
  expect(device.getCachedObject(undefined, () => ({}))).toBeNull();
  expect(device.getBindGroupLayoutDescription({})).toBeNull();
  expect(errors).toEqual([
    'attempt to cache an object without a hash',
    'layout not found',
  ]);
});
