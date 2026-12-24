import { it, expect } from 'vitest';
import vtk from 'vtk.js/Sources/vtk';
import vtkOpenGLSurfaceLICInterface from 'vtk.js/Sources/Rendering/OpenGL/SurfaceLIC/SurfaceLICInterface';
import vtkSurfaceLICInterface from 'vtk.js/Sources/Rendering/Core/SurfaceLICInterface';

it.each([
  ['vtkSurfaceLICInterface', vtkSurfaceLICInterface],
  ['vtkOpenGLSurfaceLICInterface', vtkOpenGLSurfaceLICInterface],
])('%s is restored from its state as the same class', (name, vtkClass) => {
  const licInterface = vtkClass.newInstance({ numberOfSteps: 7 });

  const restored = vtk(licInterface.getState());

  expect(restored.getClassName()).toBe(name);
  expect(restored.getNumberOfSteps()).toBe(7);
});
