import { expect, it } from 'vitest';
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
