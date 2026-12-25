import { expect } from 'vitest';

import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPixelSpaceCallbackMapper from 'vtk.js/Sources/Rendering/Core/PixelSpaceCallbackMapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';
import vtkCubeSource from 'vtk.js/Sources/Filters/Sources/CubeSource';
import vtkExternalContextRenderWindow from 'vtk.js/Sources/Rendering/OpenGL/ExternalContextRenderWindow';
import { GET_UNDERLYING_CONTEXT } from 'vtk.js/Sources/Rendering/OpenGL/RenderWindow/ContextProxy';

// What a map library asks for. Firefox copies the depth of a canvas only when
// the canvas has a stencil buffer too.
const HOST_CONTEXT_OPTIONS = {
  alpha: true,
  depth: true,
  stencil: true,
  powerPreference: 'high-performance',
};

/**
 * A stock vtk.js render window whose OpenGL view owns a real WebGL2 context.
 * It stands in for the host library that owns the context in production: the
 * external-context window is built from its canvas and gl, and the view is
 * swapped out so vtk.js no longer manages either.
 */
export function createHostContext(gc, { width = 400, height = 400 } = {}) {
  const renderWindowContainer = gc.registerDOMElement(
    document.createElement('div')
  );
  document.querySelector('body').appendChild(renderWindowContainer);

  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);

  const glWindow = gc.registerResource(renderWindow.newAPISpecificView());
  glWindow.setContainer(renderWindowContainer);
  renderWindow.addView(glWindow);
  glWindow.setSize(width, height);

  const gl = glWindow
    .get3DContext(HOST_CONTEXT_OPTIONS)
    ?.[GET_UNDERLYING_CONTEXT]?.();
  expect(gl, 'WebGL context created').toBeTruthy();

  return { gl, glWindow, renderer, renderWindow };
}

export function attachExternalWindow(gc, { gl, glWindow, renderWindow }) {
  const externalWindow = gc.registerResource(
    vtkExternalContextRenderWindow.createFromContext(glWindow.getCanvas(), gl)
  );
  renderWindow.removeView(glWindow);
  renderWindow.addView(externalWindow);
  return externalWindow;
}

export default function createExternalContextWindow(
  gc,
  { width = 400, height = 400, background = [0.2, 0.3, 0.4] } = {}
) {
  const host = createHostContext(gc, { width, height });
  const { gl, renderer, renderWindow } = host;
  renderer.setBackground(...background);

  const actor = gc.registerResource(vtkActor.newInstance());
  renderer.addActor(actor);
  const mapper = gc.registerResource(vtkMapper.newInstance());
  actor.setMapper(mapper);
  const cone = gc.registerResource(vtkConeSource.newInstance());
  mapper.setInputConnection(cone.getOutputPort());

  const externalWindow = attachExternalWindow(gc, host);
  externalWindow.setAutoClear(true);
  externalWindow.setSize(width, height);
  renderer.resetCamera();

  return { gl, externalWindow, renderer, renderWindow };
}

// Calls back in the middle of every traversal, also in those of a selector
export function addCallbackActor(gc, renderer, callback) {
  const mapper = gc.registerResource(vtkPixelSpaceCallbackMapper.newInstance());
  const source = gc.registerResource(vtkCubeSource.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  mapper.setCallback(callback);
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);
}

export function createDirtyHostResources(gl) {
  return {
    arrayBuffer: gl.createBuffer(),
    elementArrayBuffer: gl.createBuffer(),
    renderbuffer: gl.createRenderbuffer(),
    texture: gl.createTexture(),
    pixelPackBuffer: gl.createBuffer(),
    pixelUnpackBuffer: gl.createBuffer(),
    sampler: gl.createSampler(),
  };
}

export function deleteDirtyHostResources(gl, resources) {
  gl.deleteBuffer(resources.arrayBuffer);
  gl.deleteBuffer(resources.elementArrayBuffer);
  gl.deleteRenderbuffer(resources.renderbuffer);
  gl.deleteTexture(resources.texture);
  gl.deleteBuffer(resources.pixelPackBuffer);
  gl.deleteBuffer(resources.pixelUnpackBuffer);
  gl.deleteSampler(resources.sampler);
}

export function dirtyHostGLState(gl, resources) {
  gl.enable(gl.BLEND);
  gl.enable(gl.CULL_FACE);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.SCISSOR_TEST);
  gl.depthMask(false);
  gl.colorMask(true, false, true, false);
  gl.clearColor(1, 0, 0, 1);
  gl.scissor(20, 30, 80, 90);
  gl.viewport(20, 30, 120, 130);

  gl.bindBuffer(gl.ARRAY_BUFFER, resources.arrayBuffer);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, resources.elementArrayBuffer);
  gl.bindRenderbuffer(gl.RENDERBUFFER, resources.renderbuffer);

  gl.activeTexture(gl.TEXTURE3);
  gl.bindTexture(gl.TEXTURE_2D, resources.texture);
  gl.bindSampler(0, resources.sampler);

  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);

  // States resetGLState must normalize for vtk to render correctly.
  gl.enable(gl.RASTERIZER_DISCARD);
  gl.depthRange(0.2, 0.8);
  gl.enable(gl.SAMPLE_COVERAGE);
  gl.sampleCoverage(0.25, true);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, resources.pixelPackBuffer);
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, resources.pixelUnpackBuffer);

  // Defaults that applyDefaultBlendAndDepth should restore.
  gl.disable(gl.BLEND);
  gl.blendFuncSeparate(gl.ONE, gl.ZERO, gl.ONE, gl.ZERO);
  gl.depthFunc(gl.GREATER);
}

export function createHostFramebuffer(gl, width, height) {
  const framebuffer = gl.createFramebuffer();
  const colorTexture = gl.createTexture();
  const depthRenderbuffer = gl.createRenderbuffer();

  gl.bindTexture(gl.TEXTURE_2D, colorTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    width,
    height,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null
  );

  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    colorTexture,
    0
  );

  gl.bindRenderbuffer(gl.RENDERBUFFER, depthRenderbuffer);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, width, height);
  gl.framebufferRenderbuffer(
    gl.FRAMEBUFFER,
    gl.DEPTH_ATTACHMENT,
    gl.RENDERBUFFER,
    depthRenderbuffer
  );

  return { framebuffer, colorTexture, depthRenderbuffer };
}

export function deleteHostFramebuffer(gl, fbo) {
  gl.deleteFramebuffer(fbo.framebuffer);
  gl.deleteTexture(fbo.colorTexture);
  gl.deleteRenderbuffer(fbo.depthRenderbuffer);
}

// The whole picture of the framebuffer that the host has bound
export function readHost(gl) {
  const picture = new ImageData(gl.drawingBufferWidth, gl.drawingBufferHeight);
  gl.readPixels(
    0,
    0,
    picture.width,
    picture.height,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    new Uint8Array(picture.data.buffer)
  );
  return picture;
}

// A frame of a host that paints its own picture before vtk.js draws
export function paintHost(gl, externalWindow, framebuffer = null) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.disable(gl.SCISSOR_TEST);
  gl.colorMask(true, true, true, true);
  gl.depthMask(true);
  gl.clearColor(0.5, 0.5, 0.5, 1);
  gl.clearDepth(1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  externalWindow.renderExternal({
    framebuffer,
    drawBuffers: [framebuffer ? gl.COLOR_ATTACHMENT0 : gl.BACK],
  });
  return readHost(gl);
}
