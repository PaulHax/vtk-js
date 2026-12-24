import { it, expect } from 'vitest';
import vtkAnimationProxyManager from 'vtk.js/Sources/Proxy/Animation/AnimationProxyManager';
import vtkTimeStepBasedAnimationHandler from 'vtk.js/Sources/Interaction/Animations/TimeStepBasedAnimationHandler';
import vtkTimeStepBasedAnimationHandlerProxy from 'vtk.js/Sources/Proxy/Animation/TimeStepBasedAnimationHandlerProxy';

it('an animation proxy can join its manager before it has a handler', () => {
  const manager = vtkAnimationProxyManager.newInstance();
  const proxy = vtkTimeStepBasedAnimationHandlerProxy.newInstance();
  manager.addAnimation(proxy);
  expect(manager.getFrames()).toEqual([]);

  const handler = vtkTimeStepBasedAnimationHandler.newInstance({
    timeSteps: [1, 2],
  });
  proxy.setHandler(handler);
  expect(manager.getFrames()).toEqual([1, 2]);

  manager.nextFrame();
  expect(handler.getCurrentTimeStep()).toBe(2);
});
