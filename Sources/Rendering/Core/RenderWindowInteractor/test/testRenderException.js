import { it, expect, onTestFinished, vi } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import {
  createFailingScene,
  expectSameImageAfterRenderThrows,
  readCenterPixel,
  renderToImage,
} from 'vtk.js/Sources/Testing/renderTestUtils';

// Animation frames that the test draws itself. A browser draws them less often,
// or not at all, while it takes the page for hidden. An error in a frame is
// thrown out of drawFrame().
function takeOverFrames() {
  vi.useFakeTimers({
    toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
  });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  return () => {
    vi.advanceTimersToNextFrame();
  };
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'draws the scene again after a render throws',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const scene = createFailingScene(gc);
    await expectSameImageAfterRenderThrows(scene, scene.filter.setFailing);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'keeps drawing an animation after one of its frames throws',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, view, filter } = createFailingScene(gc);
    const expected = view.captureNextImage();
    renderWindow.render();
    const drawFrame = takeOverFrames();

    const interactor = renderWindow.getInteractor();
    filter.setFailing(true);
    interactor.requestAnimation('test');
    onTestFinished(() => interactor.cancelAnimation('test', true));
    expect(drawFrame).toThrow('filter failed');

    filter.setFailing(false);
    expect(await renderToImage(view, drawFrame)).toBe(await expected);

    interactor.cancelAnimation('test', true);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'keeps drawing an animation after a frame rate listener throws',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, view } = createFailingScene(gc);
    const expected = view.captureNextImage();
    renderWindow.render();
    const drawFrame = takeOverFrames();

    const interactor = renderWindow.getInteractor();
    interactor.onAnimationFrameRateUpdate(() => {
      throw new Error('filter failed');
    });
    interactor.requestAnimation('test');
    onTestFinished(() => interactor.cancelAnimation('test', true));
    drawFrame();
    // The interactor measures the frame rate once a second.
    vi.setSystemTime(Date.now() + 2000);
    expect(drawFrame).toThrow('filter failed');
    expect(await renderToImage(view, drawFrame)).toBe(await expected);

    interactor.cancelAnimation('test', true);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'ends an animation whose last frame throws',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, view, filter } = createFailingScene(gc);
    const expected = view.captureNextImage();
    renderWindow.render();
    const drawFrame = takeOverFrames();

    const interactor = renderWindow.getInteractor();
    let endedAnimations = 0;
    const subscription = interactor.onEndAnimation(() => {
      endedAnimations += 1;
    });
    onTestFinished(() => subscription.unsubscribe());
    filter.setFailing(true);
    // Without a requester to hold it open, the first frame is also the last,
    // as when the interactor animates on after a mouse wheel.
    interactor.extendAnimation(0);
    expect(drawFrame).toThrow('filter failed');
    expect(endedAnimations).toBe(1);
    // the error that surfaces is the frame's own, not one from rendering again
    expect(filter.getFailures()).toBe(1);

    filter.setFailing(false);
    expect(await renderToImage(view)).toBe(await expected);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'draws the views after one that stays broken',
  () => {
    const gc = testUtils.createGarbageCollector();
    const [broken, healthy] = [0, 1].map(() => createFailingScene(gc));
    broken.filter.setFailing(true);
    healthy.renderer.removeAllViewProps();
    const renderAll = () =>
      [broken, healthy].forEach(({ renderWindow }) => renderWindow.render());

    expect(renderAll).toThrow('filter failed');
    healthy.renderer.setBackground(0, 1, 0);
    renderAll();
    expect([...readCenterPixel(healthy.view)]).toEqual([0, 255, 0, 255]);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'throws the error of a scene that stays broken once in an animation',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, filter } = createFailingScene(gc);
    const drawFrame = takeOverFrames();

    const interactor = renderWindow.getInteractor();
    filter.setFailing(true);
    interactor.requestAnimation('test');
    onTestFinished(() => interactor.cancelAnimation('test', true));
    expect(drawFrame).toThrow('filter failed');
    drawFrame();
    drawFrame();
    expect(filter.getFailures()).toBe(3);

    interactor.cancelAnimation('test', true);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'throws the error of a listener that fails in every frame once',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow } = createFailingScene(gc);
    const drawFrame = takeOverFrames();

    const interactor = renderWindow.getInteractor();
    interactor.onAnimation(() => {
      throw new Error('filter failed');
    });
    interactor.requestAnimation('test');
    onTestFinished(() => interactor.cancelAnimation('test', true));
    expect(drawFrame).toThrow('filter failed');
    drawFrame();
    drawFrame();

    interactor.cancelAnimation('test', true);
    gc.releaseResources();
  }
);

it('calls an own render() only when the animation has ended', () => {
  const drawFrame = takeOverFrames();
  const calls = [];
  const newInteractor = macro.newInstance((publicAPI, model, values) => {
    vtkRenderWindowInteractor.extend(publicAPI, model, values);
    publicAPI.render = () => calls.push('render');
  });
  const gc = testUtils.createGarbageCollector();
  const interactor = gc.registerResource(newInteractor());
  interactor.onRenderEvent(() => calls.push('frame'));

  interactor.requestAnimation('test');
  drawFrame();
  drawFrame();
  interactor.cancelAnimation('test');
  expect(calls).toEqual(['frame', 'frame', 'render']);
  gc.releaseResources();
});
