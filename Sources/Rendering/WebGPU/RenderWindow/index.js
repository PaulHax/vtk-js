import macro from 'vtk.js/Sources/macros';
import HalfFloat from 'vtk.js/Sources/Common/Core/HalfFloat';
import { registerViewConstructor } from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUBuffer from 'vtk.js/Sources/Rendering/WebGPU/Buffer';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';
import vtkWebGPUDevice from 'vtk.js/Sources/Rendering/WebGPU/Device';
import vtkWebGPUFrameTimer from 'vtk.js/Sources/Rendering/WebGPU/FrameTimer';
import vtkWebGPUHardwareSelector from 'vtk.js/Sources/Rendering/WebGPU/HardwareSelector';
import vtkWebGPURenderTimerLog from 'vtk.js/Sources/Rendering/WebGPU/RenderTimerLog';
import vtkWebGPUViewNodeFactory, {
  registerOverride,
} from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';
import vtkRenderPass from 'vtk.js/Sources/Rendering/SceneGraph/RenderPass';
import vtkRenderWindowViewNode from 'vtk.js/Sources/Rendering/SceneGraph/RenderWindowViewNode';
import createCaptures from 'vtk.js/Sources/Rendering/SceneGraph/RenderWindowViewNode/captures';

const { vtkErrorMacro, vtkWarningMacro } = macro;

// One vtkWebGPUDevice owns the caches for each native GPUDevice. Keeping this
// mapping here lets independently created render windows share those caches.
const sharedDevices = new WeakMap();

function getSharedDevice(deviceHandle) {
  let device = sharedDevices.get(deviceHandle);
  if (!device) {
    device = vtkWebGPUDevice.newInstance();
    device.initialize(deviceHandle);
    sharedDevices.set(deviceHandle, device);
  }
  return device;
}

// The byte of a color for every half float
let halfFloatBytes = null;

function getHalfFloatBytes() {
  halfFloatBytes ??= Uint8ClampedArray.from(
    { length: 0x10000 },
    (_, bits) => 255 * HalfFloat.fromHalf(bits)
  );
  return halfFloatBytes;
}

// Tightly packed RGBA bytes from the rows of a texture copy
function packPixels(buffer, { width, height, format }, pixelsPerRow) {
  const isHalfFloat = format === 'rgba16float';
  const values = isHalfFloat ? new Uint16Array(buffer) : new Uint8Array(buffer);
  const bytes = getHalfFloatBytes();
  const toByte = isHalfFloat ? (value) => bytes[value] : (value) => value;
  const red = format.startsWith('bgra') ? 2 : 0;
  const blue = 2 - red;
  const pixels = new Uint8ClampedArray(4 * width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const source = 4 * (y * pixelsPerRow + x);
      const target = 4 * (y * width + x);
      pixels[target] = toByte(values[source + red]);
      pixels[target + 1] = toByte(values[source + 1]);
      pixels[target + 2] = toByte(values[source + blue]);
      pixels[target + 3] = toByte(values[source + 3]);
    }
  }
  return pixels;
}

// ImageData holds straight colors, and the passes draw premultiplied ones.
function toImageData({ width, height, colorValues }) {
  const pixels = Uint8ClampedArray.from(colorValues);
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    if (alpha > 0 && alpha < 255) {
      pixels[i] *= 255 / alpha;
      pixels[i + 1] *= 255 / alpha;
      pixels[i + 2] *= 255 / alpha;
    }
  }
  return new ImageData(pixels, width, height);
}

// ----------------------------------------------------------------------------
// vtkWebGPURenderWindow methods
// ----------------------------------------------------------------------------

function vtkWebGPURenderWindow(publicAPI, model) {
  // Set our className
  model.classHierarchy.push('vtkWebGPURenderWindow');

  publicAPI.getViewNodeFactory = () => model.myFactory;

  // The pass that the view made itself. Other passes belong to the application.
  const [ownRenderPass] = model.renderPasses;
  let isDeleting = false;

  // Runs a step that frees GPU objects. An application can add view nodes and
  // render passes, and when one of them throws, the view is still deleted.
  function release(step) {
    try {
      step();
    } catch (error) {
      if (!isDeleting) {
        throw error;
      }
      vtkErrorMacro(`WebGPU release failed: ${error?.message ?? error}`);
    }
  }

  function releaseViewNodeResources(viewNode, visited = new Set()) {
    if (!viewNode || visited.has(viewNode)) {
      return;
    }
    visited.add(viewNode);

    const children = viewNode.getChildren?.() || [];
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      release(() => child?.releaseGraphicsResources?.(publicAPI));
      releaseViewNodeResources(child, visited);
    }
  }

  // Each initialization calls a callback once. A callback that comes when the
  // view is ready already is called when the view is next asked to initialize,
  // which every frame does.
  const { onInitialized, invokeInitialized } = publicAPI;
  let initialization = 0;
  let hasLateCallback = false;
  // Whether a frame waits for the event, with no callback registered after it
  let frameIsQueued = false;
  let releaseCount = 0;

  publicAPI.onInitialized = (callback, priority) => {
    if (!callback?.apply) {
      return onInitialized(callback, priority);
    }
    let calledFor = null;
    hasLateCallback ||= model.initialized;
    frameIsQueued = false;
    return onInitialized((...args) => {
      if (calledFor === initialization) {
        return undefined;
      }
      calledFor = initialization;
      return callback.apply(publicAPI, args);
    }, priority);
  };

  publicAPI.invokeInitialized = (...args) => {
    initialization += 1;
    hasLateCallback = false;
    invokeInitialized(...args);
  };

  async function callLateCallbacks() {
    hasLateCallback = false;
    // As in an initialization, the callbacks run after the caller.
    await null;
    if (!model.deleted && model.initialized) {
      try {
        invokeInitialized();
      } catch (error) {
        vtkErrorMacro(
          `A callback of the initialized event failed: ${error?.message ?? error}`
        );
      }
    }
    return !model.deleted && model.initialized;
  }

  // Requests share a frame, unless a callback was registered in between, which
  // can change what the later one has to draw.
  function queueRenderAfterInitialization() {
    if (frameIsQueued) {
      return;
    }
    frameIsQueued = true;
    const subscription = onInitialized(() => {
      subscription.unsubscribe();
      frameIsQueued = false;
      // A frame that fails must not pass for a failed initialization.
      try {
        publicAPI.traverseAllPasses();
      } catch (error) {
        vtkErrorMacro(`WebGPU render failed: ${error?.message ?? error}`);
      }
    });
  }

  function handleDeviceLost(info, deviceGeneration) {
    if (
      model.deleted ||
      deviceGeneration !== model.deviceGeneration ||
      model.handlingDeviceLost
    ) {
      return;
    }

    model.handlingDeviceLost = true;
    model.deviceLostInfo = info;

    const reason = info?.reason ?? 'unknown';
    const message = info?.message || 'WebGPU device was lost.';
    vtkWarningMacro(`WebGPU device lost (${reason}): ${message}`);

    publicAPI.releaseGraphicsResources();
    const releasesBefore = releaseCount;
    publicAPI.invokeDeviceLost({
      reason,
      message,
      recoverable: reason !== 'destroyed',
    });

    // The configuration releases a device that it loses. Thus a new
    // initialization requests a replacement, from another configuration if a
    // listener set one. A destroyed device is deliberate and stays gone, and so
    // is a release by a listener.
    if (
      reason !== 'destroyed' &&
      !model.deleted &&
      releasesBefore === releaseCount
    ) {
      queueRenderAfterInitialization();
      publicAPI.initialize();
    }

    model.handlingDeviceLost = false;
  }

  function watchForDeviceLoss(device, deviceGeneration) {
    model.deviceLostSubscription?.unsubscribe();
    model.deviceLostSubscription = device.onDeviceLost(({ info }) => {
      handleDeviceLost(info, deviceGeneration);
    });
    model.pipelinesReadySubscription?.unsubscribe();
    model.pipelinesReadySubscription = device.onPipelinesReady(() => {
      if (!model.deleted && deviceGeneration === model.deviceGeneration) {
        publicAPI.invokePipelinesReady();
      }
    });
  }

  publicAPI.setPipelineCompileMode = (mode) => {
    if (mode !== 'sync' && mode !== 'async') {
      vtkErrorMacro(`Unknown pipeline compile mode ${mode}.`);
      return false;
    }
    if (model.pipelineCompileMode === mode) {
      return false;
    }
    model.pipelineCompileMode = mode;
    publicAPI.modified();
    return true;
  };

  // Auto update style
  const previousSize = [0, 0];
  function updateWindow() {
    // Canvas size
    if (model.renderable) {
      if (
        model.size[0] !== previousSize[0] ||
        model.size[1] !== previousSize[1]
      ) {
        previousSize[0] = model.size[0];
        previousSize[1] = model.size[1];
        model.canvas.setAttribute('width', model.size[0]);
        model.canvas.setAttribute('height', model.size[1]);
        publicAPI.recreateSwapChain();
      }
    }

    // ImageStream size
    if (model.viewStream) {
      // If same size that's a NoOp
      model.viewStream.setSize(model.size[0], model.size[1]);
    }

    // Offscreen ?
    model.canvas.style.display = model.useOffScreen ? 'none' : 'block';

    // Cursor type
    if (model.el) {
      model.el.style.cursor = model.cursorVisibility ? model.cursor : 'none';
    }

    // Invalidate cached DOM container size
    model.containerSize = null;
  }
  publicAPI.onModified(updateWindow);

  // An application can give a running view another canvas with setCanvas().
  function followCanvas() {
    if (model.context.canvas && model.context.canvas !== model.canvas) {
      const context = model.canvas.getContext('webgpu');
      if (context) {
        model.context = context;
        model._configured = false;
      }
    }
  }

  publicAPI.recreateSwapChain = () => {
    if (model.context) {
      followCanvas();
      model.context.unconfigure();
      model.presentationFormat = navigator.gpu.getPreferredCanvasFormat(
        model.adapter
      );

      /* eslint-disable no-undef */
      /* eslint-disable no-bitwise */
      model.context.configure({
        device: model.device.getHandle(),
        format: model.presentationFormat,
        alphaMode: 'premultiplied',
        // COPY_SRC is for reading the image back.
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.COPY_SRC,
        width: model.size[0],
        height: model.size[1],
      });
      model._configured = true;
    }
  };

  publicAPI.getCurrentTexture = () => {
    model._presentedTexture = model.context.getCurrentTexture();
    model._textureRequests += 1;
    return model._presentedTexture;
  };

  // The canvas texture of a frame starts with whatever an earlier render of
  // the same task left in it, so the first pass that writes it clears it. A
  // pass of an application can write it without a call of this method.
  publicAPI.beginPresentationWrite = () => {
    const isWritten = model._presentationWritten || model._textureRequests > 1;
    model._presentationWritten = true;
    return isWritten ? 'load' : 'clear';
  };

  // Builds myself.
  publicAPI.buildPass = (prepass) => {
    if (prepass) {
      if (!model.renderable) {
        return;
      }

      publicAPI.prepareNodes();
      publicAPI.addMissingNodes(model.renderable.getRenderersByReference());
      publicAPI.removeUnusedNodes();

      publicAPI.initialize();
    } else if (model.initialized) {
      followCanvas();
      if (!model._configured) {
        publicAPI.recreateSwapChain();
      }
      model.commandEncoder = model.device.createCommandEncoder();
      model.renderTimer.setCommandEncoder(model.commandEncoder);
      model._presentationWritten = false;
      model.frameTimer.attachCommandEncoder(model.commandEncoder);
    }
  };

  publicAPI.getFrameTimer = () => model.frameTimer;

  // Not a macro setter: the forward pass sets and resets it around every
  // traversal, and modifying the render window would invalidate every
  // renderer's uniforms each frame.
  publicAPI.setActiveRenderScale = (scale) => {
    model.activeRenderScale = scale;
  };
  publicAPI.getActiveRenderScale = () => model.activeRenderScale;

  // publicAPI.traverseRenderers = (renPass) => {
  //   // iterate over renderers
  //   const numlayers = publicAPI.getRenderable().getNumberOfLayers();
  //   const renderers = publicAPI.getChildren();
  //   for (let i = 0; i < numlayers; i++) {
  //     for (let index = 0; index < renderers.length; index++) {
  //       const renNode = renderers[index];
  //       const ren = publicAPI.getRenderable().getRenderers()[index];
  //       if (ren.getDraw() && ren.getLayer() === i) {
  //         renNode.traverse(renPass);
  //       }
  //     }
  //   }
  // };

  publicAPI.initialize = () => {
    if (model.deleted) return Promise.resolve(false);
    if (model.initialized) {
      return hasLateCallback ? callLateCallbacks() : Promise.resolve(true);
    }
    if (model.initializationPromise) {
      return model.initializationPromise;
    }
    model.deviceLostInfo = null;
    if (!navigator.gpu) {
      vtkErrorMacro('WebGPU is not enabled.');
      return Promise.resolve(false);
    }

    // releaseGraphicsResources() supersedes a pending attempt, which must then
    // leave the state of the attempt that follows it alone.
    const generation = model.deviceGeneration;
    const isSuperseded = () => generation !== model.deviceGeneration;
    model.initializing = true;
    const initializationPromise = publicAPI
      .create3DContextAsync()
      .then((ready) => {
        if (!ready || model.deleted || isSuperseded()) {
          return false;
        }
        model.initialized = true;
        publicAPI.invokeInitialized();
        return !model.deleted && !isSuperseded();
      })
      .catch((error) => {
        if (isSuperseded()) {
          return false;
        }
        model.initialized = false;
        vtkErrorMacro(
          `WebGPU initialization failed: ${error?.message ?? error}`
        );
        return false;
      })
      .finally(() => {
        if (!isSuperseded()) {
          model.initializationPromise = undefined;
          model.initializing = false;
        }
      });
    model.initializationPromise = initializationPromise;
    return initializationPromise;
  };

  publicAPI.setContainer = (el) => {
    if (model.el && model.el !== el) {
      if (model.canvas.parentNode !== model.el) {
        vtkErrorMacro('Error: canvas parent node does not match container');
      }

      // Remove canvas from previous container
      model.el.removeChild(model.canvas);

      // If the renderer has previously added
      // a background image, remove it from the DOM.
      if (model.el.contains(model.bgImage)) {
        model.el.removeChild(model.bgImage);
      }
    }

    if (model.el !== el) {
      model.el = el;
      if (model.el) {
        model.el.appendChild(model.canvas);

        // If the renderer is set to use a background
        // image, attach it to the DOM.
        if (model.useBackgroundImage) {
          model.el.appendChild(model.bgImage);
        }
      }

      // Trigger modified()
      publicAPI.modified();
    }
  };

  publicAPI.getContainer = () => model.el;

  publicAPI.getContainerSize = () => {
    if (!model.containerSize && model.el) {
      const { width, height } = model.el.getBoundingClientRect();
      model.containerSize = [width, height];
    }
    return model.containerSize || model.size;
  };

  publicAPI.getFramebufferSize = () => model.size;

  publicAPI.create3DContextAsync = async () => {
    const { deviceGeneration, webGPUConfiguration } = model;
    const ready = await webGPUConfiguration.initialize();
    if (model.deleted || deviceGeneration !== model.deviceGeneration) {
      return false;
    }
    if (!ready) {
      throw new Error('Failed to create a WebGPU device.');
    }
    const context = model.canvas.getContext('webgpu');
    if (!context) {
      throw new Error('Failed to acquire a WebGPU canvas context.');
    }
    model.context = context;
    model.adapter = webGPUConfiguration.getAdapter();
    model.device = getSharedDevice(webGPUConfiguration.getDevice());
    model.renderTimer.setDevice(model.device);
    model.frameTimer.setDevice(model.device);
    watchForDeviceLoss(model.device, deviceGeneration);
    return true;
  };

  /**
   * Supply the configuration that provides this render window's device. Render
   * windows sharing a configuration share one device and therefore one set of
   * resource caches. Passing null restores an internally created
   * configuration. This must be done before initialization.
   */
  publicAPI.setWebGPUConfiguration = (configuration) => {
    if (model.initialized || model.initializing) {
      vtkErrorMacro(
        'setWebGPUConfiguration() must be called before WebGPU initialization.'
      );
      return false;
    }
    if (
      configuration != null &&
      !configuration.isA?.('vtkWebGPUConfiguration')
    ) {
      vtkErrorMacro(
        'setWebGPUConfiguration() expects a vtkWebGPUConfiguration or null.'
      );
      return false;
    }
    if (configuration === model.webGPUConfiguration) {
      return false;
    }
    model.deviceGeneration += 1;
    if (model.ownsWebGPUConfiguration) {
      model.webGPUConfiguration.finalize();
      model.webGPUConfiguration.delete();
    }
    model.ownsWebGPUConfiguration = configuration == null;
    model.webGPUConfiguration =
      configuration ?? vtkWebGPUConfiguration.newInstance();
    model.device = null;
    model.renderTimer.setDevice(null);
    publicAPI.modified();
    return true;
  };

  publicAPI.releaseGraphicsResources = () => {
    releaseCount += 1;
    // A shared configuration may still complete after this window lets it go.
    model.deviceGeneration += 1;
    model.deviceLostSubscription?.unsubscribe();
    model.deviceLostSubscription = null;
    model.pipelinesReadySubscription?.unsubscribe();
    model.pipelinesReadySubscription = null;
    // An application can go on with its passes when the view is deleted. A
    // deleted pass has no model left, so releasing it would throw.
    (isDeleting ? [ownRenderPass] : model.renderPasses)
      ?.filter((pass) => pass && !pass.isDeleted?.())
      .forEach((pass) =>
        release(() => pass.releaseGraphicsResources?.(publicAPI))
      );
    releaseViewNodeResources(publicAPI);
    model.renderTimer.setDevice(null);
    model._presentedTexture = null;
    model.frameTimer.releaseGraphicsResources();
    model.frameTimer.setDevice(null);
    const rp = vtkRenderPass.newInstance();
    rp.setCurrentOperation('Release');
    release(() => rp.traverse(publicAPI, null));
    // The canvas of a deleted view keeps its last picture.
    if (model.context && !isDeleting) {
      model.context.unconfigure();
    }
    model.adapter = null;
    if (model.ownsWebGPUConfiguration) {
      model.webGPUConfiguration.finalize();
    }
    model.device = null;
    model.context = null;
    model.commandEncoder = null;
    model._configured = false;
    model.initialized = false;
    model.initializing = false;
    model.initializationPromise = undefined;
  };

  publicAPI.setBackgroundImage = (img) => {
    model.bgImage.src = img.src;
  };

  publicAPI.setUseBackgroundImage = (value) => {
    model.useBackgroundImage = value;

    // Add or remove the background image from the
    // DOM as specified.
    if (model.useBackgroundImage && !model.el.contains(model.bgImage)) {
      model.el.appendChild(model.bgImage);
    } else if (!model.useBackgroundImage && model.el.contains(model.bgImage)) {
      model.el.removeChild(model.bgImage);
    }
  };

  async function readTexture(texture) {
    const { width, height, format } = texture;
    const bytesPerPixel = format === 'rgba16float' ? 8 : 4;
    // Rows of a buffer copy are a multiple of 256 bytes.
    const bytesPerRow = 256 * Math.ceil((bytesPerPixel * width) / 256);
    const colorBufferWidth = bytesPerRow / bytesPerPixel;
    const colorBufferSizeInBytes = bytesPerRow * height;
    const buffer = vtkWebGPUBuffer.newInstance({ label: 'imagePixels' });
    buffer.setDevice(model.device);
    /* eslint-disable no-bitwise */
    /* eslint-disable no-undef */
    buffer.create(
      colorBufferSizeInBytes,
      GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
    );
    /* eslint-enable no-bitwise */
    const commandEncoder = model.device.createCommandEncoder();
    commandEncoder.copyTextureToBuffer(
      { texture },
      { buffer: buffer.getHandle(), bytesPerRow, rowsPerImage: height },
      [width, height]
    );
    model.device.submitCommandEncoder(commandEncoder);
    await buffer.mapAsync(GPUMapMode.READ);
    /* eslint-enable no-undef */
    const colorValues = packPixels(
      buffer.getMappedRange(),
      texture,
      colorBufferWidth
    );
    buffer.unmap();
    buffer.getHandle().destroy();
    return {
      width,
      height,
      colorBufferWidth,
      colorBufferSizeInBytes,
      colorValues,
    };
  }

  // The canvas that the last frame drew. A canvas can be read only in the task
  // that rendered it. A read in a later task gets an empty texture, which the
  // canvas then presents, so the view is drawn into it first. Frames keep no
  // copy of the canvas for a read that may never come.
  async function readCanvas() {
    if (
      model._presentedTexture &&
      model._presentedTexture !== model.context.getCurrentTexture()
    ) {
      model.renderable?.preRender();
      isDrawingForRead = true;
      try {
        publicAPI.traverseAllPasses();
      } finally {
        isDrawingForRead = false;
      }
    }
    if (!model._presentedTexture) {
      // The last frame drew nothing, or there was none.
      const [width, height] = model.size;
      return {
        width,
        height,
        colorBufferWidth: 64 * Math.ceil(width / 64),
        colorBufferSizeInBytes: 256 * Math.ceil(width / 64) * height,
        colorValues: new Uint8ClampedArray(width * height * 4),
      };
    }
    return readTexture(model._presentedTexture);
  }

  // The color texture that the first render pass blits to the canvas, unless it
  // needs more than one blit to put the image together or magnifies it
  function getImageTexture() {
    const renderPass = model.renderPasses?.[0];
    if (renderPass?.holdsImage?.() === false) {
      return null;
    }
    const opaquePass = renderPass?.getOpaquePass?.();
    const texture =
      opaquePass?.getResolveColorTexture?.() ?? opaquePass?.getColorTexture?.();
    return texture?.getHandle() ?? null;
  }

  async function getPixelsAsync() {
    const texture = getImageTexture();
    return texture ? readTexture(texture) : readCanvas();
  }
  publicAPI.getPixelsAsync = getPixelsAsync;

  // Whether a capture right after a frame can read the canvas. An application
  // can configure the canvas or read the pixels in its own way, and its passes
  // can keep the image off the canvas.
  const canReadCanvas = () =>
    publicAPI.getPixelsAsync === getPixelsAsync &&
    // eslint-disable-next-line no-bitwise, no-undef
    ((model._presentedTexture?.usage ?? 0) & GPUTextureUsage.COPY_SRC) !== 0;

  // A copy of the canvas with the canvases of props over it
  async function copyCanvas() {
    const result = await (canReadCanvas()
      ? readTexture(model._presentedTexture)
      : publicAPI.getPixelsAsync());
    const temporaryCanvas = document.createElement('canvas');
    const temporaryContext = temporaryCanvas.getContext('2d');
    temporaryCanvas.width = result.width;
    temporaryCanvas.height = result.height;
    temporaryContext.putImageData(toImageData(result), 0, 0);

    // Get current client rect to place canvas
    const mainBoundingClientRect = model.canvas.getBoundingClientRect();

    const renderWindow = model.renderable;
    const renderers = renderWindow.getRenderers();
    renderers.forEach((renderer) => {
      const viewProps = renderer.getViewProps();
      viewProps.forEach((viewProp) => {
        // Check if the prop has a container that should have canvas
        if (viewProp.getContainer) {
          const container = viewProp.getContainer();
          const canvasList = container.getElementsByTagName('canvas');
          // Go throughout all canvas and copy it into temporary main canvas
          for (let i = 0; i < canvasList.length; i++) {
            const currentCanvas = canvasList[i];
            const boundingClientRect = currentCanvas.getBoundingClientRect();
            const newXPosition =
              boundingClientRect.x - mainBoundingClientRect.x;
            const newYPosition =
              boundingClientRect.y - mainBoundingClientRect.y;
            temporaryContext.drawImage(
              currentCanvas,
              newXPosition,
              newYPosition
            );
          }
        }
      });
    });

    return temporaryCanvas;
  }

  // Whether readCanvas() draws a frame, which is no image for captures
  let isDrawingForRead = false;

  const captures = createCaptures(publicAPI, model, (size) => {
    model.size = size;
    publicAPI.modified();
  });

  publicAPI.captureNextImage = (
    format = 'image/png',
    { resetCamera = false, size = null, scale = 1 } = {}
  ) => {
    if (model.deleted) {
      return null;
    }
    const captureSize =
      !!size || scale !== 1
        ? (size || captures.getViewSize().map((val) => val * scale)).map(
            (val) => Math.max(1, Math.round(val))
          )
        : null;
    return captures.request({ format, size: captureSize, resetCamera });
  };

  publicAPI.traverseAllPasses = () => {
    if (model.deleted) {
      return;
    }
    // if we are not initialized then we call initialize
    // which is async so we will not actually get a render
    // so we queue up another traverse for when we are initialized
    if (!model.initialized) {
      queueRenderAfterInitialization();
      publicAPI.initialize();
    } else {
      // A frame of the timer holds one render and nothing else, also when the
      // render before it threw.
      const { renderTimer } = model;
      renderTimer.markFrame();
      renderTimer.markStartEvent('vtkRenderWindow::Render');
      model.frameTimer.beginFrame();
      model._presentedTexture = null;
      model._textureRequests = 0;
      try {
        if (model.renderPasses) {
          for (let index = 0; index < model.renderPasses.length; ++index) {
            model.renderPasses[index].traverse(publicAPI, null);
          }
        }
        model.frameTimer.endFrame(model.commandEncoder);
        if (model.commandEncoder) {
          model.device.submitCommandEncoder(model.commandEncoder);
          model.commandEncoder = null;
          const publishImage = isDrawingForRead ? null : captures.frameDrawn();
          if (publishImage) {
            copyCanvas()
              .then(publishImage)
              .catch((error) => {
                // The readback is aborted when its device goes away. A capture
                // then waits for the next frame.
                if (!model.deleted && error?.name !== 'AbortError') {
                  vtkErrorMacro(
                    `WebGPU capture failed: ${error?.message ?? error}`
                  );
                }
              });
          }
        }
      } finally {
        renderTimer.markEndEvent();
        renderTimer.markFrame();
      }
    }
  };

  publicAPI.setViewStream = (stream) => {
    if (model.viewStream === stream) {
      return false;
    }
    if (model.subscription) {
      model.subscription.unsubscribe();
      model.subscription = null;
    }
    model.viewStream = stream;
    if (model.viewStream) {
      // Force background to be transparent + render
      const mainRenderer = model.renderable.getRenderers()[0];
      mainRenderer.getBackgroundByReference()[3] = 0;

      // Enable display of the background image
      publicAPI.setUseBackgroundImage(true);

      // Bind to remote stream
      model.subscription = model.viewStream.onImageReady((e) =>
        publicAPI.setBackgroundImage(e.image)
      );
      model.viewStream.setSize(model.size[0], model.size[1]);
      model.viewStream.invalidateCache();
      model.viewStream.render();

      publicAPI.modified();
    }
    return true;
  };

  publicAPI.getUniquePropID = () => model.nextPropID++;

  publicAPI.getPropFromID = (id) => {
    for (let i = 0; i < model.children.length; i++) {
      const res = model.children[i].getPropFromID(id);
      if (res !== null) {
        return res;
      }
    }
    return null;
  };

  publicAPI.createSelector = () => {
    const ret = vtkWebGPUHardwareSelector.newInstance();
    ret.setWebGPURenderWindow(publicAPI);
    return ret;
  };

  const superSetSize = publicAPI.setSize;
  publicAPI.setSize = (...args) => {
    const modified = superSetSize(...args);
    if (modified) {
      publicAPI.invokeWindowResizeEvent({
        width: model.size[0],
        height: model.size[1],
      });
    }
    return modified;
  };

  // Validate multiSample — WebGPU only supports 1 or 4
  const superSetMultiSample = publicAPI.setMultiSample;
  publicAPI.setMultiSample = (count) => {
    if (count !== 1 && count !== 4) {
      vtkErrorMacro(
        `Invalid multiSample value: ${count}. Supported values are 1 and 4. Ignoring.`
      );
      return false;
    }
    return superSetMultiSample(count);
  };

  const { releaseGraphicsResources, delete: deleteView } = publicAPI;
  publicAPI.delete = () => {
    if (model.deleted) return;
    captures.cancel();
    isDeleting = true;
    if (model.device || model.initializing || model.initialized) {
      releaseGraphicsResources();
    } else if (model.ownsWebGPUConfiguration) {
      model.webGPUConfiguration.finalize();
    }
    publicAPI.setViewStream();
    model.renderTimer.delete();
    model.frameTimer.delete();
    if (model.ownsWebGPUConfiguration) {
      model.webGPUConfiguration.delete();
    }
    deleteView();
  };
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

const DEFAULT_VALUES = {
  initialized: false,
  initializing: false,
  initializationPromise: undefined,
  handlingDeviceLost: false,
  deviceGeneration: 0,
  deviceLostInfo: null,
  deviceLostSubscription: null,
  pipelinesReadySubscription: null,
  pipelineCompileMode: 'sync',
  context: null,
  adapter: null,
  webGPUConfiguration: null,
  ownsWebGPUConfiguration: true,
  device: null,
  canvas: null,
  cursorVisibility: true,
  cursor: 'pointer',
  containerSize: null,
  notifyStartCaptureImage: false,
  imageFormat: 'image/png',
  useOffScreen: false,
  useBackgroundImage: false,
  nextPropID: 1,
  xrSupported: false,
  presentationFormat: null,
  multiSample: 1,
  activeRenderScale: [1, 1],
};

// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, { renderPasses: [] }, initialValues);
  // A render window always holds a configuration, owning one of its own until
  // an application supplies it. Initialization therefore never has to decide
  // where its device comes from. The device belongs to the configuration.
  model.device = null;
  model.ownsWebGPUConfiguration = model.webGPUConfiguration == null;
  model.webGPUConfiguration =
    model.webGPUConfiguration ?? vtkWebGPUConfiguration.newInstance();

  // Create internal instances
  model.canvas = document.createElement('canvas');
  model.canvas.style.width = '100%';
  model._textureRequests = 0;

  // Create internal bgImage
  model.bgImage = new Image();
  model.bgImage.style.position = 'absolute';
  model.bgImage.style.left = '0';
  model.bgImage.style.top = '0';
  model.bgImage.style.width = '100%';
  model.bgImage.style.height = '100%';
  model.bgImage.style.zIndex = '-1';

  // Inheritance
  vtkRenderWindowViewNode.extend(publicAPI, model, initialValues);

  model.myFactory = vtkWebGPUViewNodeFactory.newInstance();

  model.renderTimer = vtkWebGPURenderTimerLog.newInstance();
  model.frameTimer = vtkWebGPUFrameTimer.newInstance();

  // setup default forward pass rendering
  model.renderPasses[0] = vtkForwardPass.newInstance();

  if (!model.selector) {
    model.selector = vtkWebGPUHardwareSelector.newInstance();
    model.selector.setWebGPURenderWindow(publicAPI);
  }

  macro.event(publicAPI, model, 'imageReady');
  macro.event(publicAPI, model, 'initialized');
  macro.event(publicAPI, model, 'deviceLost');
  macro.event(publicAPI, model, 'pipelinesReady');

  // Build VTK API
  macro.get(publicAPI, model, [
    'commandEncoder',
    'pipelineCompileMode',
    'deviceLostInfo',
    'device',
    'renderTimer',
    'webGPUConfiguration',
    'presentationFormat',
    'useBackgroundImage',
    'xrSupported',
    'multiSample',
  ]);

  macro.setGet(publicAPI, model, [
    'initialized',
    'context',
    'canvas',
    'renderPasses',
    'notifyStartCaptureImage',
    'cursor',
    'useOffScreen',
    'multiSample',
  ]);

  macro.setGetArray(publicAPI, model, ['size'], 2);
  macro.event(publicAPI, model, 'windowResizeEvent');

  // Object methods
  vtkWebGPURenderWindow(publicAPI, model);
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(extend, 'vtkWebGPURenderWindow');

// ----------------------------------------------------------------------------
// Register API specific RenderWindow implementation
// ----------------------------------------------------------------------------

registerViewConstructor('WebGPU', newInstance);

// ----------------------------------------------------------------------------

export default {
  newInstance,
  extend,
};

// Register ourself to WebGPU backend if imported
registerOverride('vtkRenderWindow', newInstance);
