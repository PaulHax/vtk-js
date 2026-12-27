import { it, expect } from 'vitest';
import vtkCamera from 'vtk.js/Sources/Rendering/Core/Camera';
import vtkCubeAxesActor from 'vtk.js/Sources/Rendering/Core/CubeAxesActor';

it('vtkCubeAxesActor draws the axis labels given to newInstance', () => {
  const axisLabels = ['Right', 'Anterior', 'Superior'];
  const actor = vtkCubeAxesActor.newInstance({
    axisLabels,
    dataBounds: [-1, 1, -1, 1, -1, 1],
  });
  actor.setCamera(vtkCamera.newInstance({ position: [3, 4, 5] }));

  expect(actor.getAxisLabels()).toEqual(axisLabels);
  expect(actor.getTextValues()).toEqual(expect.arrayContaining(axisLabels));
});

it.for([
  ['no option', {}],
  ['undefined', { axisLabels: undefined }],
  ['null', { axisLabels: null }],
  ['two labels', { axisLabels: ['Time', 'Depth'] }],
])('vtkCubeAxesActor has default axis labels with %s', ([, options]) => {
  const actor = vtkCubeAxesActor.newInstance({
    ...options,
    dataBounds: [-1, 1, -1, 1, -1, 1],
  });
  actor.setCamera(vtkCamera.newInstance({ position: [3, 4, 5] }));

  const defaults = ['X-Axis', 'Y-Axis', 'Z-Axis'];
  expect(actor.getAxisLabels()).toEqual(defaults);
  expect(actor.getTextValues()).toEqual(expect.arrayContaining(defaults));
});
