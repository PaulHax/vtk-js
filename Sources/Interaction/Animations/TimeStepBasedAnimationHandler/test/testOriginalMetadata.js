import { it, expect } from 'vitest';
import vtkTimeStepBasedAnimationHandler from 'vtk.js/Sources/Interaction/Animations/TimeStepBasedAnimationHandler';

it('vtkTimeStepBasedAnimationHandler returns its original metadata', () => {
  const metadata = { camera: { viewAngle: 12 } };
  const handler = vtkTimeStepBasedAnimationHandler.newInstance({
    originalMetadata: metadata,
  });
  expect(handler.getOriginalMetadata()).toBe(metadata);

  const sceneMetadata = {};
  handler.setScene([], sceneMetadata, () => {});
  expect(handler.getOriginalMetadata()).toBe(sceneMetadata);
});
