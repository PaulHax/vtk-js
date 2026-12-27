import { it, expect, onTestFinished, vi } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import {
  createFailingScene,
  expectSameImageAfterRenderThrows,
  readCenterPixel,
  renderToImage,
} from 'vtk.js/Sources/Testing/renderTestUtils';

function nextFrame() {
  return new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });
}

// An exception out of an animation frame is uncaught, so it reaches window
// error listeners, where an application reports it.
function collectUncaughtErrors() {
  allowLogs('error', /filter failed/);
  const messages = [];
  const onError = (event) => {
    messages.push(event.error.message);
    event.preventDefault();
  };
  window.addEventListener('error', onError);
  onTestFinished(() => window.removeEventListener('error', onError));
  return messages;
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
    const errors = collectUncaughtErrors();

    const interactor = renderWindow.getInteractor();
    filter.setFailing(true);
    interactor.requestAnimation('test');
    onTestFinished(() => interactor.cancelAnimation('test', true));
    await nextFrame();
    expect(errors).toEqual(['filter failed']);

    filter.setFailing(false);
    expect(await renderToImage(view, nextFrame)).toBe(await expected);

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
    const errors = collectUncaughtErrors();

    const interactor = renderWindow.getInteractor();
    interactor.onAnimationFrameRateUpdate(() => {
      throw new Error('filter failed');
    });
    // The interactor measures the frame rate once a second.
    const now = vi.spyOn(Date, 'now');
    onTestFinished(() => now.mockRestore());
    now.mockReturnValue(1000);
    interactor.requestAnimation('test');
    onTestFinished(() => interactor.cancelAnimation('test', true));
    await nextFrame();
    now.mockReturnValue(3000);
    await nextFrame();
    expect(errors).toEqual(['filter failed']);
    expect(await renderToImage(view, nextFrame)).toBe(await expected);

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
    const errors = collectUncaughtErrors();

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
    await nextFrame();
    expect(errors).toEqual(['filter failed']);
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
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, filter } = createFailingScene(gc);
    const errors = collectUncaughtErrors();

    const interactor = renderWindow.getInteractor();
    filter.setFailing(true);
    interactor.requestAnimation('test');
    onTestFinished(() => interactor.cancelAnimation('test', true));
    await nextFrame();
    await nextFrame();
    await nextFrame();
    expect(errors).toEqual(['filter failed']);

    interactor.cancelAnimation('test', true);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'throws the error of a listener that fails in every frame once',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow } = createFailingScene(gc);
    const errors = collectUncaughtErrors();

    const interactor = renderWindow.getInteractor();
    interactor.onAnimation(() => {
      throw new Error('filter failed');
    });
    interactor.requestAnimation('test');
    onTestFinished(() => interactor.cancelAnimation('test', true));
    await nextFrame();
    await nextFrame();
    await nextFrame();
    expect(errors).toEqual(['filter failed']);

    interactor.cancelAnimation('test', true);
    gc.releaseResources();
  }
);

it('calls an own render() only when the animation has ended', async () => {
  const calls = [];
  const newInteractor = macro.newInstance((publicAPI, model, values) => {
    vtkRenderWindowInteractor.extend(publicAPI, model, values);
    publicAPI.render = () => calls.push('render');
  });
  const gc = testUtils.createGarbageCollector();
  const interactor = gc.registerResource(newInteractor());
  interactor.onRenderEvent(() => calls.push('frame'));

  interactor.requestAnimation('test');
  await nextFrame();
  await nextFrame();
  interactor.cancelAnimation('test');
  expect(calls).toEqual(['frame', 'frame', 'render']);
  gc.releaseResources();
});
