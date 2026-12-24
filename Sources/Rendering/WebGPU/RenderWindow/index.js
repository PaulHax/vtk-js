import macro from 'vtk.js/Sources/macros';
import { registerViewConstructor } from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUBuffer from 'vtk.js/Sources/Rendering/WebGPU/Buffer';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';
import vtkWebGPUDevice from 'vtk.js/Sources/Rendering/WebGPU/Device';
import vtkWebGPUFrameTimer from 'vtk.js/Sources/Rendering/WebGPU/FrameTimer';
import vtkWebGPUHardwareSelector from 'vtk.js/Sources/Rendering/WebGPU/HardwareSelector';
import vtkWebGPUViewNodeFactory, {
  registerOverride,
} from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';
import vtkRenderPass from 'vtk.js/Sources/Rendering/SceneGraph/RenderPass';
import vtkRenderWindowViewNode from 'vtk.js/Sources/Rendering/SceneGraph/RenderWindowViewNode';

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

// Tightly packed RGBA with straight alpha, as ImageData holds it, from rows
// of the canvas texture. The canvas holds premultiplied color in RGBA or BGRA
// order.
function straightRGBA(bytes, bytesPerRow, width, height, bgra) {
  const red = bgra ? 2 : 0;
  const blue = bgra ? 0 : 2;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const source = y * bytesPerRow + x * 4;
      const target = (y * width + x) * 4;
      const alpha = bytes[source + 3];
      const scale = alpha > 0 ? 255 / alpha : 0;
      pixels[target] = bytes[source + red] * scale;
      pixels[target + 1] = bytes[source + 1] * scale;
      pixels[target + 2] = bytes[source + blue] * scale;
      pixels[target + 3] = alpha;
    }
  }
  return pixels;
}

// const IS_CHROME = navigator.userAgent.indexOf('Chrome') !== -1;
const SCREENSHOT_PLACEHOLDER = {
  position: 'absolute',
  top: 0,
  left: 0,
  width: '100%',
  height: '100%',
};

// ----------------------------------------------------------------------------
// vtkWebGPURenderWindow methods
// ----------------------------------------------------------------------------

function vtkWebGPURenderWindow(publicAPI, model) {
  // Set our className
  model.classHierarchy.push('vtkWebGPURenderWindow');

  publicAPI.getViewNodeFactory = () => model.myFactory;

  function releaseViewNodeResources(viewNode, visited = new Set()) {
    if (!viewNode || visited.has(viewNode)) {
      return;
    }
    visited.add(viewNode);

    const children = viewNode.getChildren?.() || [];
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      child?.releaseGraphicsResources?.();
      releaseViewNodeResources(child, visited);
    }
  }

  let pendingRender = null;

  function cancelPendingRender() {
    pendingRender?.unsubscribe();
    pendingRender = null;
  }

  function queueRenderAfterInitialization() {
    if (!pendingRender) {
      const subscription = publicAPI.onInitialized(() => {
        if (pendingRender === subscription) {
          cancelPendingRender();
          // A frame that fails must not pass for a failed initialization.
          try {
            publicAPI.traverseAllPasses();
          } catch (error) {
            vtkErrorMacro(`WebGPU render failed: ${error?.message ?? error}`);
          }
        }
      });
      pendingRender = subscription;
    }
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
    const recoveryGeneration = model.deviceGeneration;
    publicAPI.invokeDeviceLost({
      reason,
      message,
      recoverable: reason !== 'destroyed',
    });

    // The configuration releases a device that it loses. Thus a new
    // initialization requests a replacement. A destroyed device is deliberate
    // and stays gone.
    if (
      reason !== 'destroyed' &&
      recoveryGeneration === model.deviceGeneration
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

  publicAPI.recreateSwapChain = () => {
    if (model.context) {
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
        // COPY_SRC lets each frame keep a copy of the presented image.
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
    model._presentationAcquired = true;
    return model.context.getCurrentTexture();
  };

  // The canvas texture of a frame starts with whatever an earlier render of
  // the same task left in it, so the first pass that writes it clears it.
  publicAPI.beginPresentationWrite = () => {
    const loadOp = model._presentationWritten ? 'load' : 'clear';
    model._presentationWritten = true;
    return loadOp;
  };

  // The canvas can be read only in the task that rendered it. Each frame
  // that drew to it therefore copies it into a texture that outlives the
  // task, which is what captures read: the composited image of every
  // renderer, viewport and layer, at the canvas size.
  function copyPresentedImage(commandEncoder) {
    const source = model.context.getCurrentTexture();
    let target = model._presentedImage;
    if (
      target?.width !== source.width ||
      target?.height !== source.height ||
      target?.format !== source.format
    ) {
      target?.destroy();
      /* eslint-disable no-undef */
      /* eslint-disable no-bitwise */
      target = model.device.getHandle().createTexture({
        label: 'presentedImage',
        size: [source.width, source.height],
        format: source.format,
        usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
      });
      /* eslint-enable no-bitwise */
      /* eslint-enable no-undef */
      model._presentedImage = target;
    }
    commandEncoder.copyTextureToTexture(
      { texture: source },
      { texture: target },
      [source.width, source.height]
    );
  }

  function destroyPresentedImage() {
    model._presentedImage?.destroy();
    model._presentedImage = undefined;
  }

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
      if (!model._configured) {
        publicAPI.recreateSwapChain();
      }
      model.commandEncoder = model.device.createCommandEncoder();
      model._presentationAcquired = false;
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
      return Promise.resolve(true);
    }
    if (model.initializationPromise) {
      return model.initializationPromise;
    }
    model.deviceLostInfo = null;
    if (!navigator.gpu) {
      cancelPendingRender();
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
        cancelPendingRender();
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
    publicAPI.modified();
    return true;
  };

  publicAPI.releaseGraphicsResources = () => {
    // A shared configuration may still complete after this window lets it go.
    model.deviceGeneration += 1;
    cancelPendingRender();
    model.deviceLostSubscription?.unsubscribe();
    model.deviceLostSubscription = null;
    model.pipelinesReadySubscription?.unsubscribe();
    model.pipelinesReadySubscription = null;
    if (model.renderPasses) {
      for (let i = 0; i < model.renderPasses.length; i++) {
        model.renderPasses[i]?.releaseGraphicsResources?.();
      }
    }
    releaseViewNodeResources(publicAPI);
    destroyPresentedImage();
    model.frameTimer.releaseGraphicsResources();
    model.frameTimer.setDevice(null);
    const rp = vtkRenderPass.newInstance();
    rp.setCurrentOperation('Release');
    rp.traverse(publicAPI, null);
    if (model.context) {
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

  async function getCanvasDataURL(format = model.imageFormat) {
    const result = await publicAPI.getPixelsAsync();
    const temporaryCanvas = document.createElement('canvas');
    const temporaryContext = temporaryCanvas.getContext('2d');
    temporaryCanvas.width = result.width;
    temporaryCanvas.height = result.height;
    temporaryContext.putImageData(
      new ImageData(result.colorValues, result.width, result.height),
      0,
      0
    );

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

    const screenshot = temporaryCanvas.toDataURL(format);
    temporaryCanvas.remove();
    publicAPI.invokeImageReady(screenshot);
  }

  publicAPI.captureNextImage = (
    format = 'image/png',
    { resetCamera = false, size = null, scale = 1 } = {}
  ) => {
    if (model.deleted) {
      return null;
    }
    model.imageFormat = format;
    const previous = model.notifyStartCaptureImage;
    model.notifyStartCaptureImage = true;

    model._screenshot = {
      size:
        !!size || scale !== 1
          ? size || model.size.map((val) => val * scale)
          : null,
    };

    return new Promise((resolve, reject) => {
      const subscription = publicAPI.onImageReady((imageURL) => {
        if (model._screenshot.size === null) {
          model.notifyStartCaptureImage = previous;
          subscription.unsubscribe();
          if (model._screenshot.placeHolder) {
            // resize the main canvas back to its original size and show it
            model.size = model._screenshot.originalSize;

            // process the resize
            publicAPI.modified();

            // restore the saved camera parameters, if applicable
            if (model._screenshot.cameras) {
              model._screenshot.cameras.forEach(({ restoreParamsFn, arg }) =>
                restoreParamsFn(arg)
              );
            }

            // Trigger a render at the original size
            publicAPI.traverseAllPasses();

            // Remove and clean up the placeholder, revealing the original
            model.el.removeChild(model._screenshot.placeHolder);
            model._screenshot.placeHolder.remove();
            model._screenshot = null;
          }
          resolve(imageURL);
        } else {
          // Create a placeholder image overlay while we resize and render
          const tmpImg = document.createElement('img');
          tmpImg.style = SCREENSHOT_PLACEHOLDER;
          tmpImg.src = imageURL;
          model._screenshot.placeHolder = model.el.appendChild(tmpImg);

          // hide the main canvas
          model.canvas.style.display = 'none';

          // remember the main canvas original size, then resize it
          model._screenshot.originalSize = model.size;
          model.size = model._screenshot.size;
          model._screenshot.size = null;

          // process the resize
          publicAPI.modified();

          if (resetCamera) {
            const isUserResetCamera = resetCamera !== true;

            // If resetCamera was requested, we first save camera parameters
            // from all the renderers, so we can restore them later
            model._screenshot.cameras = model.renderable
              .getRenderers()
              .map((renderer) => {
                const camera = renderer.getActiveCamera();
                const params = camera.get(
                  'focalPoint',
                  'position',
                  'parallelScale'
                );

                return {
                  resetCameraArgs: isUserResetCamera ? { renderer } : undefined,
                  resetCameraFn: isUserResetCamera
                    ? resetCamera
                    : renderer.resetCamera,
                  restoreParamsFn: camera.set,
                  // "clone" the params so we don't keep refs to properties
                  arg: JSON.parse(JSON.stringify(params)),
                };
              });

            // Perform the resetCamera() on each renderer only after capturing
            // the params from all active cameras, in case there happen to be
            // linked cameras among the renderers.
            model._screenshot.cameras.forEach(
              ({ resetCameraFn, resetCameraArgs }) =>
                resetCameraFn(resetCameraArgs)
            );
          }

          // Trigger a render at the custom size
          publicAPI.traverseAllPasses();
        }
      });
    });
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
      model.frameTimer.beginFrame();
      if (model.renderPasses) {
        for (let index = 0; index < model.renderPasses.length; ++index) {
          model.renderPasses[index].traverse(publicAPI, null);
        }
      }
      if (model.commandEncoder && model._presentationAcquired) {
        copyPresentedImage(model.commandEncoder);
      }
      model.frameTimer.endFrame(model.commandEncoder);
      if (model.commandEncoder) {
        model.device.submitCommandEncoder(model.commandEncoder);
        model.commandEncoder = null;
        if (model.notifyStartCaptureImage) {
          getCanvasDataURL(model.imageFormat);
        }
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

  publicAPI.getPixelsAsync = async () => {
    const texture = model._presentedImage;
    if (!texture) {
      // Nothing was presented yet: the canvas is transparent.
      const [width, height] = model.size;
      return {
        width,
        height,
        colorValues: new Uint8ClampedArray(width * height * 4),
      };
    }
    const { width, height } = texture;
    // Rows of a buffer copy are a multiple of 256 bytes.
    const bytesPerRow = 256 * Math.ceil((4 * width) / 256);
    const buffer = vtkWebGPUBuffer.newInstance({ label: 'presentedPixels' });
    buffer.setDevice(model.device);
    /* eslint-disable no-bitwise */
    /* eslint-disable no-undef */
    buffer.create(
      bytesPerRow * height,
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
    const colorValues = straightRGBA(
      new Uint8Array(buffer.getMappedRange()),
      bytesPerRow,
      width,
      height,
      texture.format.startsWith('bgra')
    );
    buffer.unmap();
    buffer.getHandle().destroy();
    return { width, height, colorValues };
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

  const deleteView = publicAPI.delete;
  publicAPI.delete = () => {
    if (model.deleted) return;
    if (model.device || model.initializing || model.initialized) {
      publicAPI.releaseGraphicsResources();
    } else {
      cancelPendingRender();
      if (model.ownsWebGPUConfiguration) {
        model.webGPUConfiguration.finalize();
      }
    }
    publicAPI.setViewStream();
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
  renderPasses: [],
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
  Object.assign(model, DEFAULT_VALUES, initialValues);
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
