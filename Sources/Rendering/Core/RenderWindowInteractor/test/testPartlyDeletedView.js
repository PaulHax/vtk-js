import { it, expect } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';

// Ending an animation draws a last frame, so an application that deletes the
// parts of a view one by one gets a frame of what is left.
it
  .skipIf(__VTK_TEST_NO_WEBGL__ && !__VTK_TEST_WEBGPU__)
  .each(['renderer', 'renderWindow', 'view'])(
  'ends the animation of a view whose %s was deleted first',
  async (part) => {
    const gc = testUtils.createGarbageCollector();
    const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
    const renderer = gc.registerResource(vtkRenderer.newInstance());
    renderWindow.addRenderer(renderer);
    const view = gc.registerResource(
      renderWindow.newAPISpecificView(__VTK_TEST_WEBGPU__ ? 'WebGPU' : 'WebGL')
    );
    view.setContainer(testUtils.createRenderContainer(gc, 50));
    view.setSize(50, 50);
    renderWindow.addView(view);
    const interactor = gc.registerResource(
      vtkRenderWindowInteractor.newInstance()
    );
    interactor.setView(view);
    const initialized = __VTK_TEST_WEBGPU__
      ? new Promise((resolve) => {
          view.onInitialized(resolve);
        })
      : null;
    interactor.initialize();
    await initialized;

    let endedAnimations = 0;
    interactor.onEndAnimation(() => {
      endedAnimations += 1;
    });
    interactor.requestAnimation('test');
    ({ renderer, renderWindow, view })[part].delete();

    interactor.delete();
    expect(endedAnimations).toBe(1);
    expect(interactor.isDeleted()).toBe(true);
    gc.releaseResources();
  }
);
