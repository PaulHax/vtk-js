import { it, expect } from 'vitest';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import createExternalContextWindow, { paintHost } from './helpers';

function createDirtyHostResources(gl) {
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

function deleteDirtyHostResources(gl, resources) {
  gl.deleteBuffer(resources.arrayBuffer);
  gl.deleteBuffer(resources.elementArrayBuffer);
  gl.deleteRenderbuffer(resources.renderbuffer);
  gl.deleteTexture(resources.texture);
  gl.deleteBuffer(resources.pixelPackBuffer);
  gl.deleteBuffer(resources.pixelUnpackBuffer);
  gl.deleteSampler(resources.sampler);
}

function dirtyHostGLState(gl, resources) {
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

  // Defaults that applyVTKRenderDefaults should restore.
  gl.disable(gl.BLEND);
  gl.blendFuncSeparate(gl.ONE, gl.ZERO, gl.ONE, gl.ZERO);
  gl.depthFunc(gl.GREATER);
}

function createHostFramebuffer(gl, width, height) {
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

function deleteHostFramebuffer(gl, fbo) {
  gl.deleteFramebuffer(fbo.framebuffer);
  gl.deleteTexture(fbo.colorTexture);
  gl.deleteRenderbuffer(fbo.depthRenderbuffer);
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test renderExternal resets host GL state and applies vtk.js defaults',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { gl, externalWindow } = createExternalContextWindow(gc);

    const hostResources = createDirtyHostResources(gl);
    dirtyHostGLState(gl, hostResources);

    externalWindow.prepareExternalRender();

    expect(gl.isEnabled(gl.BLEND), 'Blending is enabled').toBe(true);
    expect(
      gl.getParameter(gl.BLEND_SRC_RGB),
      'RGB blend source matches vtk.js default'
    ).toBe(gl.SRC_ALPHA);
    expect(
      gl.getParameter(gl.DEPTH_FUNC),
      'Depth function matches vtk.js default'
    ).toBe(gl.LEQUAL);
    expect(
      gl.isEnabled(gl.RASTERIZER_DISCARD),
      'RASTERIZER_DISCARD disabled'
    ).toBe(false);
    expect(
      Array.from(gl.getParameter(gl.DEPTH_RANGE)),
      'DEPTH_RANGE reset to default'
    ).toEqual([0, 1]);
    expect(gl.isEnabled(gl.SAMPLE_COVERAGE), 'SAMPLE_COVERAGE disabled').toBe(
      false
    );
    expect(
      gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING),
      'PIXEL_PACK_BUFFER unbound'
    ).toBe(null);
    expect(
      gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING),
      'PIXEL_UNPACK_BUFFER unbound'
    ).toBe(null);
    gl.activeTexture(gl.TEXTURE0);
    expect(
      gl.getParameter(gl.SAMPLER_BINDING),
      'No sampler object overrides the texture parameters'
    ).toBe(null);

    externalWindow.renderExternal();

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const px = new Uint8Array(4);
    gl.readPixels(5, 5, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    expect(
      px[0] > 20 && px[1] > 40 && px[2] > 60,
      `Shared render cleared the full framebuffer despite host state, got rgba(${px[0]},${px[1]},${px[2]},${px[3]})`
    ).toBeTruthy();

    deleteDirtyHostResources(gl, hostResources);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test host-declared framebuffer state avoids readbacks',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { gl, externalWindow, renderer } = createExternalContextWindow(gc);
    const property = renderer.getActors()[0].getProperty();

    // Warm up: first render compiles shaders and fills the per-context
    // constants cache (MAX_DRAW_BUFFERS), which legitimately query.
    property.setOpacity(0.5);
    externalWindow.renderExternal({ framebuffer: null });
    property.setOpacity(1);
    externalWindow.renderExternal({ framebuffer: null });

    const hostFramebuffer = createHostFramebuffer(gl, 400, 400);

    const originalGetParameter = gl.getParameter.bind(gl);
    const framebufferReadbacks = [];
    const otherReadbacks = [];
    gl.getParameter = (pname) => {
      if (
        pname === gl.FRAMEBUFFER_BINDING ||
        (pname >= gl.DRAW_BUFFER0 && pname < gl.DRAW_BUFFER0 + 16)
      ) {
        framebufferReadbacks.push(pname);
      } else {
        otherReadbacks.push(pname);
      }
      return originalGetParameter(pname);
    };

    // The host changes bindings through the shared context. Declaring the new
    // value lets vtk restore it without querying WebGL.
    gl.bindFramebuffer(gl.FRAMEBUFFER, hostFramebuffer.framebuffer);
    externalWindow.renderExternal({
      framebuffer: hostFramebuffer.framebuffer,
      drawBuffers: [gl.COLOR_ATTACHMENT0],
    });
    expect(
      framebufferReadbacks.length,
      'renderExternal with host state queries no framebuffer state'
    ).toBe(0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    externalWindow.renderExternal({ framebuffer: null });
    expect(
      framebufferReadbacks.length,
      'switching back to the default framebuffer also avoids a query'
    ).toBe(0);

    // Translucent geometry goes through a framebuffer of vtk.js. The way back
    // costs a query, but one that does not wait for the GPU.
    property.setOpacity(0.5);
    externalWindow.renderExternal({ framebuffer: null });
    expect(framebufferReadbacks.splice(0)).toEqual([gl.FRAMEBUFFER_BINDING]);
    expect(otherReadbacks, 'no other state is read back').toEqual([]);

    // Without host state, vtk must read the shared context.
    gl.bindFramebuffer(gl.FRAMEBUFFER, hostFramebuffer.framebuffer);
    externalWindow.renderExternal();
    expect(
      framebufferReadbacks.length,
      'renderExternal without host state falls back to querying'
    ).toBeGreaterThan(0);

    gl.getParameter = originalGetParameter;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    deleteHostFramebuffer(gl, hostFramebuffer);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test a pick between two host renders keeps the framebuffer of the host',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { gl, externalWindow, renderer } = createExternalContextWindow(gc);
    const hostFramebuffer = createHostFramebuffer(gl, 400, 400);
    const selector = externalWindow.getSelector();
    selector.attach(externalWindow, renderer);
    selector.setArea(0, 0, 10, 10);

    externalWindow.renderExternal({
      framebuffer: hostFramebuffer.framebuffer,
      drawBuffers: [gl.COLOR_ATTACHMENT0],
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    selector.captureBuffers();
    expect(
      gl.getParameter(gl.FRAMEBUFFER_BINDING),
      'The framebuffer of the last frame is not bound again'
    ).toBe(null);

    deleteHostFramebuffer(gl, hostFramebuffer);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test renderExternal draws into the currently bound host framebuffer',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { gl, externalWindow } = createExternalContextWindow(gc);

    const hostFramebuffer = createHostFramebuffer(gl, 400, 400);
    gl.bindFramebuffer(gl.FRAMEBUFFER, hostFramebuffer.framebuffer);
    expect(
      gl.checkFramebufferStatus(gl.FRAMEBUFFER),
      'Host framebuffer is complete'
    ).toBe(gl.FRAMEBUFFER_COMPLETE);
    gl.drawBuffers([gl.NONE]);

    externalWindow.renderExternal();

    gl.bindFramebuffer(gl.FRAMEBUFFER, hostFramebuffer.framebuffer);
    const px = new Uint8Array(4);
    gl.readPixels(200, 200, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    expect(
      px[0] > 0 || px[1] > 0 || px[2] > 0,
      `Shared render wrote into the host framebuffer, got rgba(${px[0]},${px[1]},${px[2]},${px[3]})`
    ).toBeTruthy();

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    deleteHostFramebuffer(gl, hostFramebuffer);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test renderExternal leaves scissor state at the GL default',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { gl, externalWindow, renderer } = createExternalContextWindow(gc);

    // The host owns the buffer contents and the vtk renderer covers only part
    // of it, so the scissor rect the renderer clear establishes is a strict
    // subset of the drawing buffer.
    externalWindow.setAutoClear(false);
    renderer.setViewport(0, 0, 0.5, 1);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.clearColor(1, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    externalWindow.renderExternal({ framebuffer: null });

    expect(
      gl.isEnabled(gl.SCISSOR_TEST),
      'SCISSOR_TEST is disabled when renderExternal returns'
    ).toBe(false);
    expect(
      Array.from(gl.getParameter(gl.SCISSOR_BOX)),
      'Scissor box covers the drawing buffer when renderExternal returns'
    ).toEqual([0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight]);

    // A host that tracks no scissor state of its own — MapLibre's Context has
    // no scissor value, so its post-custom-layer setDirty() cannot restore one
    // — clears the whole buffer for its next frame.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clearColor(0, 0, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const outside = new Uint8Array(4);
    gl.readPixels(300, 200, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, outside);
    expect(
      outside[2] > 200 && outside[0] < 30,
      `Host clear reaches outside the vtk viewport, got rgba(${outside.join(',')})`
    ).toBeTruthy();

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test renderExternal culls the same faces in every frame',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { gl, externalWindow, renderer } = createExternalContextWindow(gc);
    renderer.getActors()[0].getProperty().setFrontfaceCulling(true);

    const picture = paintHost(gl, externalWindow);
    expect(countDifferingPixels(paintHost(gl, externalWindow), picture)).toBe(
      0
    );

    gc.releaseResources();
  }
);
