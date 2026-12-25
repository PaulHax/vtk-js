import macro from 'vtk.js/Sources/macros';
import { extend as extendOpenGLRenderWindow } from 'vtk.js/Sources/Rendering/OpenGL/RenderWindow';
import vtkExternalContextRenderer from 'vtk.js/Sources/Rendering/OpenGL/ExternalContextRenderer';
import createHostDepth from 'vtk.js/Sources/Rendering/OpenGL/ExternalContextRenderWindow/hostDepth';

// Pixel-store parameter name paired with its GL default. A string default
// names another GL enum to read off the context.
const PIXEL_STORE_STATE = [
  ['PACK_ALIGNMENT', 4],
  ['UNPACK_ALIGNMENT', 4],
  ['UNPACK_FLIP_Y_WEBGL', false],
  ['UNPACK_PREMULTIPLY_ALPHA_WEBGL', false],
  ['UNPACK_COLORSPACE_CONVERSION_WEBGL', 'BROWSER_DEFAULT_WEBGL'],
  ['PACK_ROW_LENGTH', 0],
  ['PACK_SKIP_ROWS', 0],
  ['PACK_SKIP_PIXELS', 0],
  ['UNPACK_ROW_LENGTH', 0],
  ['UNPACK_IMAGE_HEIGHT', 0],
  ['UNPACK_SKIP_ROWS', 0],
  ['UNPACK_SKIP_PIXELS', 0],
  ['UNPACK_SKIP_IMAGES', 0],
];

// Supported pixel-store params and limits never change for a given context;
// resetGLState runs in the host's render loop, so compute them once.
const contextConstantsCache = new WeakMap();

function getContextConstants(gl) {
  let constants = contextConstantsCache.get(gl);
  if (!constants) {
    constants = {
      pixelStoreState: PIXEL_STORE_STATE.filter(
        ([paramName]) => gl[paramName] !== undefined
      ),
      maxDrawBuffers: gl.drawBuffers ? gl.getParameter(gl.MAX_DRAW_BUFFERS) : 0,
      textureUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
    };
    contextConstantsCache.set(gl, constants);
  }
  return constants;
}

function isWebGL2Context(gl) {
  return (
    typeof WebGL2RenderingContext !== 'undefined' &&
    gl instanceof WebGL2RenderingContext
  );
}

// Renderer clears enable SCISSOR_TEST and narrow the box to the renderer's
// tiled rect, and nothing in the render path turns it back off. Scissor is the
// one piece of state whose leak silently clips the *host*: a host that does not
// track scissor (MapLibre's Context has no scissor value, so the setDirty() it
// runs after a custom layer cannot restore one) then draws and clears through
// vtk's rect. Restore the GL default rather than the host's prior value —
// reading it back would cost an isEnabled plus a SCISSOR_BOX getParameter, the
// synchronous CPU/GPU syncs this module exists to avoid.
function resetScissorToGLDefault(gl) {
  gl.disable(gl.SCISSOR_TEST);
  gl.scissor(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
}

// Empties a framebuffer of vtk.js
function clearFramebuffer(gl, color) {
  gl.disable(gl.SCISSOR_TEST);
  gl.colorMask(true, true, true, true);
  gl.depthMask(true);
  gl.clearColor(...color);
  gl.clearDepth(1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
}

// The blend enable, blend function and depth function vtk.js draws with. They
// are the only pieces of GL state resetGLState leaves at a non-GL default, so
// this is where all three are set.
function applyVTKRenderDefaults(gl) {
  gl.blendFuncSeparate(
    gl.SRC_ALPHA,
    gl.ONE_MINUS_SRC_ALPHA,
    gl.ONE,
    gl.ONE_MINUS_SRC_ALPHA
  );
  gl.depthFunc(gl.LEQUAL);
  gl.enable(gl.BLEND);
}

function readDrawBuffers(gl) {
  return Array.from(
    { length: getContextConstants(gl).maxDrawBuffers },
    (_, i) => gl.getParameter(gl.DRAW_BUFFER0 + i)
  );
}

// Binds the framebuffer that the host wants the picture in. Its draw buffers
// are part of it, so this returns a function that sets those of the host again.
function bindHostFramebuffer(gl, hostState) {
  const framebuffer =
    hostState && 'framebuffer' in hostState
      ? hostState.framebuffer
      : gl.getParameter(gl.FRAMEBUFFER_BINDING);

  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  if (!framebuffer) {
    gl.readBuffer(gl.BACK);
    gl.drawBuffers([gl.BACK]);
    return () => {};
  }
  const drawBuffers = hostState?.drawBuffers ?? readDrawBuffers(gl);
  // WebGL draws nothing while a color attachment is active that the shader does
  // not write, and most shaders of vtk.js write only the first
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  return () => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.drawBuffers(drawBuffers);
  };
}

// Only writes: reading most of this state back waits for the GPU process.
function resetGLState(gl, shaderCache) {
  const { pixelStoreState, textureUnits } = getContextConstants(gl);

  gl.disable(gl.CULL_FACE);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.POLYGON_OFFSET_FILL);
  gl.disable(gl.STENCIL_TEST);
  if (gl.SAMPLE_ALPHA_TO_COVERAGE) {
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
  }
  // Hosts using transform feedback can leave RASTERIZER_DISCARD enabled,
  // which silently produces blank vtk frames. Force-clear it.
  gl.disable(gl.RASTERIZER_DISCARD);
  // Reset SAMPLE_COVERAGE — a non-default value would cull vtk fragments in
  // multisampled contexts.
  gl.disable(gl.SAMPLE_COVERAGE);
  gl.sampleCoverage(1, false);

  gl.blendEquation(gl.FUNC_ADD);
  gl.blendColor(0, 0, 0, 0);

  gl.colorMask(true, true, true, true);
  gl.clearColor(0, 0, 0, 0);

  gl.depthMask(true);
  gl.clearDepth(1);
  gl.depthRange(0, 1);

  gl.stencilMask(0xffffffff);
  gl.stencilFunc(gl.ALWAYS, 0, 0xffffffff);
  gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
  gl.clearStencil(0);

  gl.cullFace(gl.BACK);
  gl.frontFace(gl.CCW);

  gl.polygonOffset(0, 0);

  gl.activeTexture(gl.TEXTURE0);
  // A sampler object overrides the filters and wrapping of a texture
  for (let unit = 0; unit < textureUnits; unit++) {
    gl.bindSampler(unit, null);
  }

  pixelStoreState.forEach(([paramName, defaultValue]) => {
    const value =
      typeof defaultValue === 'string' ? gl[defaultValue] : defaultValue;
    gl.pixelStorei(gl[paramName], value);
  });

  if (gl.bindRenderbuffer) {
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  }

  // Unbind PBOs. A bound PIXEL_UNPACK_BUFFER turns texImage2D's data argument
  // into a buffer offset (silent corruption); a bound PIXEL_PACK_BUFFER
  // routes readPixels into the buffer instead of returning data.
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);

  gl.useProgram(null);

  gl.lineWidth(1);

  resetScissorToGLDefault(gl);
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);

  if (gl.bindVertexArray) {
    gl.bindVertexArray(null);
  }

  applyVTKRenderDefaults(gl);

  if (shaderCache) {
    shaderCache.setLastShaderProgramBound(null);
  }
}

function vtkExternalContextRenderWindow(publicAPI, model) {
  model.classHierarchy.push('vtkExternalContextRenderWindow');

  let renderCallback = null;
  // Set while a request to render has to wait for the running render
  let holdsRequests = false;
  let renderRequested = false;
  // Set when the next traversal is that of a selector
  let selecting = false;
  let drawsSelection = false;
  let drawing = false;
  // Number of the frame, or of the selection that is drawn between two frames
  let picture = 0;
  let depthCaptured = false;
  let returnDrawBuffers = null;
  const hostDepth = createHostDepth(publicAPI);
  const superGet3DContext = publicAPI.get3DContext;
  const superTraverseAllPasses = publicAPI.traverseAllPasses;

  function takeContext() {
    resetGLState(model.context, publicAPI.getShaderCache());
    // vtkOpenGLRenderWindow skips calls that would not change this state
    model.cullFaceEnabled = false;
    model.cullFaceMode = model.context.BACK;
  }

  function returnContext() {
    const gl = model.context;
    if (!gl) return;
    resetScissorToGLDefault(gl);
    // A host that binds no vertex array would edit the one of vtk.js
    gl.bindVertexArray(null);
    gl.useProgram(null);
    publicAPI.getShaderCache()?.setLastShaderProgramBound(null);
  }

  function draw() {
    const nested = drawing;
    picture += nested ? 0 : 1;
    drawing = true;
    depthCaptured = false;
    try {
      // A pass can create its framebuffer before a delegate builds the nodes,
      // which is when a window initializes itself
      publicAPI.initialize();
      superTraverseAllPasses();
    } finally {
      drawing = nested;
    }
  }

  // A selector reads what it draws at once, so it cannot wait for the host.
  // Its framebuffer has to be emptied here, because the renderers may leave it
  // as it is, like that of the host.
  function drawSelection() {
    const held = holdsRequests;
    selecting = false;
    drawsSelection = true;
    holdsRequests = true;
    try {
      clearFramebuffer(model.context, [0, 0, 0, 0]);
      draw();
    } finally {
      holdsRequests = held;
      drawsSelection = false;
    }
    selecting = true;
  }

  // Between two frames a selection starts from the state that the host left, on
  // a canvas that the host may have resized. Inside a frame both are right.
  function selectorChanged(selector) {
    if (!drawing) {
      if (selector) {
        publicAPI.syncSizeFromCanvas();
        takeContext();
      } else {
        returnContext();
      }
    }
    selecting = !!selector;
  }

  // The depth that the last frame captured belongs to a picture that the host
  // has replaced, so even a renderer that preserves its buffers starts anew.
  function beforeDepthCapture(renderer) {
    if (
      !depthCaptured &&
      (renderer.getPreserveColorBuffer() || renderer.getPreserveDepthBuffer())
    ) {
      // The color holds the depth, with the far plane at 1 in the red channel
      clearFramebuffer(model.context, [1, 0, 0, 1]);
    }
    depthCaptured = true;
  }

  publicAPI.getViewNodeFactory().registerOverride('vtkRenderer', () =>
    vtkExternalContextRenderer.newInstance({
      selectorChanged,
      getPicture: () => picture,
      isSelecting: () => drawsSelection,
      beforeDepthCapture,
      hostDepth,
    })
  );

  // Every vtk-side render request — interactor forceRender, widget updates,
  // renderWindow.render() — reaches this view as a traverseAllPasses call.
  // Redirecting here (rather than at the interactor RenderEvent) keeps all
  // external-context draws inside renderExternal() with or without an interactor.
  //
  // A request that arrives while renderExternal is drawing must not start a
  // nested render pass, and bouncing it straight to the host would schedule
  // a redundant repaint of the frame being painted right now. Defer it: at
  // most one deferred request is forwarded to the host after the in-progress
  // render completes. A selection does not end in the picture of the host, so
  // it is neither redirected nor deferred.
  publicAPI.traverseAllPasses = () => {
    if (selecting) {
      drawSelection();
      return;
    }
    if (holdsRequests) {
      renderRequested = true;
      return;
    }
    if (renderCallback) {
      renderCallback();
      return;
    }
    draw();
  };

  publicAPI.setRenderCallback = (callback) => {
    renderCallback = callback || null;
  };

  publicAPI.renderExternal = (hostState) => {
    holdsRequests = true;
    try {
      publicAPI.prepareExternalRender(hostState);
      if (model.renderable) {
        model.renderable.preRender?.();
        // What was requested until now, say by a resize, is in this frame
        renderRequested = false;
        draw();
      }
    } finally {
      holdsRequests = false;
      returnDrawBuffers?.();
      returnDrawBuffers = null;
      returnContext();
      if (renderRequested) {
        renderRequested = false;
        renderCallback?.();
      }
    }
  };

  publicAPI.get3DContext = (options) => {
    if (model.context) {
      return model.context;
    }
    return superGet3DContext(options);
  };

  // The canvas of a host has no container of vtk.js, so its own CSS size counts.
  // It has none while the host keeps it out of the page.
  publicAPI.getComputedDevicePixelRatio = () => {
    const { width } = model.canvas.getBoundingClientRect();
    return width ? model.size[0] / width : 1;
  };

  /**
   * Sync internal size state from the canvas's actual drawing buffer dimensions.
   * Use this when sharing a WebGL context with another library (like MapLibre)
   * that manages the canvas size. Returns true if size changed.
   */
  publicAPI.syncSizeFromCanvas = () => {
    if (!model.context) return false;
    const width = model.context.drawingBufferWidth;
    const height = model.context.drawingBufferHeight;
    return publicAPI.setSize(width, height);
  };

  publicAPI.prepareExternalRender = (hostState) => {
    publicAPI.syncSizeFromCanvas();
    if (!model.context) return;
    returnDrawBuffers = bindHostFramebuffer(model.context, hostState);
    takeContext();
  };

  publicAPI.releaseGraphicsResources = macro.chain(
    hostDepth.release,
    publicAPI.releaseGraphicsResources
  );

  publicAPI.delete = macro.chain(() => {
    renderCallback = null;
    hostDepth.release();
  }, publicAPI.delete);
}

const DEFAULT_VALUES = {
  autoClear: false,
};

export function extend(publicAPI, model, initialValues = {}) {
  const mergedValues = { ...DEFAULT_VALUES, ...initialValues };
  extendOpenGLRenderWindow(publicAPI, model, mergedValues);
  macro.setGet(publicAPI, model, ['autoClear']);
  vtkExternalContextRenderWindow(publicAPI, model);
}

export const newInstance = macro.newInstance(
  extend,
  'vtkExternalContextRenderWindow'
);

export function createFromContext(canvas, gl, options = {}) {
  if (!isWebGL2Context(gl)) {
    throw new Error('vtkExternalContextRenderWindow requires a WebGL2 context');
  }
  if (gl.canvas && gl.canvas !== canvas) {
    throw new Error(
      'vtkExternalContextRenderWindow requires the provided canvas to match gl.canvas'
    );
  }

  return newInstance({
    ...options,
    canvas,
    context: gl,
    manageCanvas: false,
    webgl2: true,
  });
}

export default { newInstance, extend, createFromContext };
