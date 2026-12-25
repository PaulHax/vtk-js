import { it, expect, onTestFinished, vi } from 'vitest';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import {
  createFailingScene,
  expectSameImageAfterRenderThrows,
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
