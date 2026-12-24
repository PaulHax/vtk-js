import { it, expect } from 'vitest';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkTimeStepBasedAnimationHandler from 'vtk.js/Sources/Interaction/Animations/TimeStepBasedAnimationHandler';

it('vtkTimeStepBasedAnimationHandler animates the renderer of its scene', () => {
  const renderer = vtkRenderer.newInstance();
  const handler = vtkTimeStepBasedAnimationHandler.newInstance();
  handler.setScene([], { camera: { viewAngle: 20 } }, () => {}, renderer);
  handler.setData({
    timeSteps: [
      { time: 0 },
      { time: 1, camera: { position: [0, 0, 5] }, background: [1, 0, 0] },
    ],
  });

  handler.setCurrentTimeStep(1);

  const camera = renderer.getActiveCamera();
  expect(camera.getPosition()).toEqual([0, 0, 5]);
  expect(camera.getViewAngle()).toBe(20);
  expect(renderer.getBackground()).toEqual([1, 0, 0, 1]);
});
