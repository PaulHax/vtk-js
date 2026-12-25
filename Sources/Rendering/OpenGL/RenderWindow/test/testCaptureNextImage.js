import { expect, it } from 'vitest';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';
import {
  createConeActor,
  createTrackedRenderView,
} from 'vtk.js/Sources/Testing/renderTestUtils';

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'captures the next frame even if a selection comes first',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    const actor = createConeActor(gc);
    renderer.addActor(actor);
    renderer.resetCamera();
    const captureRedActor = async (beforeRender) => {
      actor.getProperty().setColor(0, 0, 1);
      renderWindow.render();
      actor.getProperty().setColor(1, 0, 0);
      const captured = view.captureNextImage();
      await beforeRender?.();
      renderWindow.render();
      return testUtils.getImageDataFromURI(await captured);
    };

    const image = await captureRedActor();
    const imageAfterSelection = await captureRedActor(() =>
      view.getSelector().selectAsync(renderer, 100, 100, 100, 100)
    );
    expect(countDifferingPixels(imageAfterSelection, image)).toBe(0);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'captures a window that has child windows',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    renderer.addActor(createConeActor(gc));
    renderer.resetCamera();
    const capture = async () => {
      const captured = view.captureNextImage();
      renderWindow.render();
      return testUtils.getImageDataFromURI(await captured);
    };
    const imageWithoutChild = await capture();

    const child = gc.registerResource(vtkRenderWindow.newInstance());
    renderWindow.addRenderWindow(child);
    const childView = view.addMissingNode(child);
    childView.setContainer(testUtils.createRenderContainer(gc));
    childView.setSize(100, 100);

    expect(countDifferingPixels(await capture(), imageWithoutChild)).toBe(0);
    gc.releaseResources();
  },
  10000
);
