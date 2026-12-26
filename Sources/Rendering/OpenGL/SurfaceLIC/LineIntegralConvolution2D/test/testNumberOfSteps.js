import { it, expect } from 'vitest';
import vtkLineIntegralConvolution2D from 'vtk.js/Sources/Rendering/OpenGL/SurfaceLIC/LineIntegralConvolution2D';

it('vtkLineIntegralConvolution2D gives access to its number of steps', () => {
  const convolution = vtkLineIntegralConvolution2D.newInstance({
    numberOfSteps: 20,
  });
  expect(convolution.getNumberOfSteps()).toBe(20);

  convolution.setNumberOfSteps(30);
  expect(convolution.get('numberOfSteps')).toEqual({ numberOfSteps: 30 });
});

it('vtkLineIntegralConvolution2D keeps its misspelled accessors', () => {
  const convolution = vtkLineIntegralConvolution2D.newInstance();
  convolution.setNuberOfSteps(30);
  expect(convolution.getNuberOfSteps()).toBe(30);
  expect(convolution.getNumberOfSteps()).toBe(30);
});
