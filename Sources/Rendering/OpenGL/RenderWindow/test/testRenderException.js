import { expect, it, vi } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import {
  createConeActor,
  createFailingFilter,
  createTrackedRenderView,
  expectSameImageAfterRenderThrows,
} from 'vtk.js/Sources/Testing/renderTestUtils';

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'draws the same image after a translucent actor throws',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const scene = createTrackedRenderView(gc);
    const filter = createFailingFilter(gc);
    // The translucent pass draws the second cone into a framebuffer it owns,
    // with a blend function of its own, and throws there. The opaque cone
    // shows what later renders draw with.
    scene.renderer.addActor(createConeActor(gc, { center: [-0.4, 0, 0] }));
    scene.renderer.addActor(
      createConeActor(gc, { center: [0.4, 0, 0], opacity: 0.5, filter })
    );
    scene.renderer.resetCamera();
    await expectSameImageAfterRenderThrows(scene, filter.setFailing);
    gc.releaseResources();
  }
);

// WebXR and hosts that share their context render vtk.js into a framebuffer
// of their own, which no vtkFramebuffer tracks.
it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'rebinds a framebuffer bound by the host after a translucent actor throws',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    const filter = createFailingFilter(gc);
    renderer.addActor(createConeActor(gc, { opacity: 0.5, filter }));
    renderer.resetCamera();
    renderWindow.render();

    const gl = view.getContext();
    const hostFramebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, hostFramebuffer);
    filter.setFailing(true);
    expect(() => renderWindow.render()).toThrow('filter failed');
    expect(gl.getParameter(gl.FRAMEBUFFER_BINDING)).toBe(hostFramebuffer);
    expect(view.getActiveFramebuffer()).toBeNull();

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(hostFramebuffer);
    gc.releaseResources();
  }
);

// Reading a binding back from GL can stall the frame
it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'renders opaque actors without reading the framebuffer binding',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    renderer.addActor(createConeActor(gc));
    renderer.resetCamera();
    renderWindow.render();

    const gl = view.getContext();
    const getParameter = vi.spyOn(gl, 'getParameter');
    renderWindow.render();
    expect(getParameter).not.toHaveBeenCalledWith(gl.FRAMEBUFFER_BINDING);

    getParameter.mockRestore();
    gc.releaseResources();
  }
);
