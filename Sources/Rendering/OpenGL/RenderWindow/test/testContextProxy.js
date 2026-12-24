import { expect, it } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import {
  createConeActor,
  createTrackedRenderView,
  readCenterPixel,
} from 'vtk.js/Sources/Testing/renderTestUtils';

function createFramebuffer(gl, [width, height]) {
  const framebuffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  [
    [gl.RGBA8, gl.COLOR_ATTACHMENT0],
    [gl.DEPTH_COMPONENT16, gl.DEPTH_ATTACHMENT],
  ].forEach(([format, attachment]) => {
    const renderbuffer = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer);
    gl.renderbufferStorage(gl.RENDERBUFFER, format, width, height);
    gl.framebufferRenderbuffer(
      gl.FRAMEBUFFER,
      attachment,
      gl.RENDERBUFFER,
      renderbuffer
    );
  });
  return framebuffer;
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'keeps the framebuffer that another library bound on the same canvas',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    // Both the translucent pass and the selector draw into a framebuffer of
    // their own and then return to the previous one.
    renderer.addActor(createConeActor(gc, { opacity: 0.5 }));
    renderer.resetCamera();
    renderWindow.render();
    const pixel = readCenterPixel(view);

    // not the proxy that vtk.js draws with
    const gl = view.getCanvas().getContext('webgl2');
    const framebuffer = createFramebuffer(gl, view.getSize());
    renderWindow.render();
    expect(gl.getParameter(gl.FRAMEBUFFER_BINDING)).toBe(framebuffer);
    expect(readCenterPixel(view)).toEqual(pixel);

    const selector = view.getSelector();
    selector.attach(view, renderer);
    selector.setArea(0, 0, 10, 10);
    selector.captureBuffers();
    expect(gl.getParameter(gl.FRAMEBUFFER_BINDING)).toBe(framebuffer);
    gc.releaseResources();
  }
);
