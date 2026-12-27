/// <reference types="@webgpu/types" />

import { Nullable, Size, Vector2 } from '../../../types';
import { vtkSubscription } from '../../../interfaces';
import {
  IRenderWindowViewNodeInitialValues,
  vtkRenderWindowViewNode,
} from '../../SceneGraph/RenderWindowViewNode';
import { vtkViewNode } from '../../SceneGraph/ViewNode';
import vtkRenderPass from '../../SceneGraph/RenderPass';
import vtkRenderer from '../../Core/Renderer';
import vtkViewStream from '../../../IO/Core/ImageStream/ViewStream';
import vtkWebGPUDevice from '../Device';
import { vtkWebGPUFrameTimer } from '../FrameTimer';
import { vtkWebGPUConfiguration } from '../Configuration';
import { vtkWebGPURenderTimerLog } from '../RenderTimerLog';
import vtkWebGPUViewNodeFactory from '../ViewNodeFactory';

export interface IWebGPURenderWindowInitialValues extends IRenderWindowViewNodeInitialValues {
  initialized?: boolean;
  initializing?: boolean;
  handlingDeviceLost?: boolean;
  deviceGeneration?: number;
  deviceLostInfo?: Nullable<GPUDeviceLostInfo>;
  context?: Nullable<GPUCanvasContext>;
  adapter?: Nullable<GPUAdapter>;
  device?: Nullable<vtkWebGPUDevice>;
  canvas?: Nullable<HTMLCanvasElement>;
  cursorVisibility?: boolean;
  cursor?: string;
  containerSize?: Nullable<Size>;
  renderPasses?: vtkRenderPass[];
  notifyStartCaptureImage?: boolean;
  imageFormat?: string;
  useOffScreen?: boolean;
  useBackgroundImage?: boolean;
  nextPropID?: number;
  xrSupported?: boolean;
  presentationFormat?: Nullable<GPUTextureFormat>;
  webGPUConfiguration?: Nullable<vtkWebGPUConfiguration>;
  multiSample?: 1 | 4;
  pipelineCompileMode?: WebGPUPipelineCompileMode;
}

export interface IWebGPUCaptureOptions {
  resetCamera?: boolean | ((options: { renderer: vtkRenderer }) => void);
  size?: Nullable<Vector2>;
  scale?: number;
}

/**
 * How a render window compiles render pipelines it has not used before.
 */
export type WebGPUPipelineCompileMode = 'sync' | 'async';

/**
 * The payload of the deviceLost event.
 */
export interface IWebGPUDeviceLostEvent {
  reason: GPUDeviceLostReason;
  message: string;

  /**
   * False when the device was lost because it was destroyed, in which case no
   * new device is acquired.
   */
  recoverable: boolean;
}

/**
 * The payload of the windowResize event.
 */
export interface IWebGPUWindowResizeEvent {
  width: number;
  height: number;
}

/**
 * An image read back from the GPU.
 */
export interface IWebGPUPixels {
  width: number;
  height: number;

  /**
   * The width, in texels, of the readback buffer. Rounded up so that a row is
   * a multiple of 256 bytes, as WebGPU requires.
   */
  colorBufferWidth: number;

  /**
   * The size of the readback buffer. A texel takes 8 bytes in the color texture
   * of a pass, and 4 on the canvas.
   */
  colorBufferSizeInBytes: number;

  /**
   * The RGBA values of the image, tightly packed at `width` pixels per row and
   * with the top row first. The colors are premultiplied by alpha, and those of
   * an `ImageData` are not.
   */
  colorValues: Uint8ClampedArray;
}

export interface vtkWebGPURenderWindow extends vtkRenderWindowViewNode {
  /**
   * Get the factory creating the WebGPU view nodes of this render window.
   */
  getViewNodeFactory(): vtkWebGPUViewNodeFactory;

  /**
   * Reconfigure the canvas context for the current device and size.
   */
  recreateSwapChain(): void;

  /**
   * Get the texture the canvas context is presenting this frame. Every
   * render of the same task gets the same texture.
   */
  getCurrentTexture(): GPUTexture;

  /**
   * Get the load operation of a render pass that writes the canvas texture:
   * `'clear'` for the first such pass of a frame, `'load'` for later ones.
   * The pass clears to transparent black, `[0, 0, 0, 0]`, so each frame
   * starts from a cleared canvas, outside every renderer viewport too, even
   * when an earlier render in the same task drew to the same texture. The
   * first pass may load instead if it overwrites every pixel of the canvas.
   *
   * Every call of `getCurrentTexture` in a frame counts as a pass that writes
   * the texture. A pass should therefore get it once, before it calls this
   * method.
   */
  beginPresentationWrite(): 'clear' | 'load';

  /**
   * Builds myself: adopt the renderers of the renderable as children and, on
   * the second visit, create the command encoder of the frame.
   * @param {Boolean} prepass
   */
  buildPass(prepass: boolean): void;

  /**
   * Start acquiring the adapter, the device and the canvas context, unless
   * they are available or that is already under way. The initialized event
   * fires once they are available.
   *
   * Returns a promise of a boolean, true when the render window is ready to
   * render. It resolves to false, and never rejects, when:
   * - the browser does not expose WebGPU,
   * - the adapter, device or canvas context could not be acquired,
   * - the render window is deleted, or was deleted while waiting,
   * - releaseGraphicsResources() ran or the device was lost while waiting,
   * - a listener of the initialized event threw.
   *
   * A later call starts a new attempt after any of these, except on a deleted
   * render window. The type is any, so that a class or a callback that returns
   * nothing here still fits.
   */
  initialize(): any;

  /**
   * Move the canvas into a container element.
   * @param {HTMLElement} el The container element.
   */
  setContainer(el: Nullable<HTMLElement>): void;

  /**
   * Get the container element.
   */
  getContainer(): Nullable<HTMLElement>;

  /**
   * Get the size of the container element, falling back to the size of the
   * render window when there is no container.
   */
  getContainerSize(): Vector2;

  /**
   * Get the frame buffer size.
   */
  getFramebufferSize(): Vector2;

  /**
   * Request the adapter and the device, watch the device for loss, and get
   * the WebGPU context of the canvas. Resolves to true once the context is
   * ready, and to false when the render window was deleted or
   * releaseGraphicsResources() ran while waiting. Rejects when the adapter,
   * device or canvas context could not be acquired.
   */
  create3DContextAsync(): Promise<any>;

  /**
   * Release the resources of the render passes and of every view node, and
   * drop the adapter, device and context. The render window initializes again
   * on the next traversal.
   */
  releaseGraphicsResources(): void;

  /**
   * @param {HTMLImageElement} img The background image.
   */
  setBackgroundImage(img: HTMLImageElement): void;

  /**
   * Add or remove the background image from the container.
   * @param {Boolean} value
   */
  setUseBackgroundImage(value: boolean): void;

  /**
   * Capture a screenshot of the contents of this render window: the image
   * the canvas presents at the next frame, with the canvases of props that
   * have their own container drawn over it. If the canvas cannot be read, the
   * image is the one of `getPixelsAsync`. The options object can include a
   * `size` array (`[w, h]`) or a `scale` floating point value, as well as a
   * `resetCamera` boolean. Captures that wait at the same time each get their
   * own format and size. Returns a promise that resolves to the captured
   * screenshot, or to an empty string when the render window is deleted first.
   * Returns null when it was already deleted.
   * @param {String} format
   * @param {IWebGPUCaptureOptions} options
   */
  captureNextImage(
    format?: string,
    options?: IWebGPUCaptureOptions
  ): Nullable<Promise<string>>;

  /**
   * Traverse the render passes, submitting the command encoder of the frame
   * when they are done. Queues the traversal until the device is available
   * when the render window is not initialized yet. Requests made while
   * initializing share one pending traversal, canceled by resource release.
   */
  traverseAllPasses(): void;

  /**
   * @param {vtkViewStream} stream The vtkViewStream instance.
   */
  setViewStream(stream: vtkViewStream): boolean;

  /**
   * Get an id no other prop of this render window uses, for hardware
   * selection.
   */
  getUniquePropID(): number;

  /**
   * Get the view node of the prop holding an id, or null when none does.
   * @param {Number} id
   */
  getPropFromID(id: number): Nullable<vtkViewNode>;

  /**
   * Read back the image of the last frame: every renderer, viewport and layer
   * composited, at the canvas size, whatever the image reduction factor of the
   * forward pass. The counterpart of `vtkRenderWindow::GetPixelData` in VTK.
   *
   * The pixels come from the color texture of the first render pass. What later
   * passes draw on the canvas is only in a capture (`captureNextImage`).
   *
   * They come from the canvas if the first pass has no color texture with the
   * whole image (see `holdsImage` of the forward pass). A canvas can be read
   * only in the task that rendered it, so a call in a later task then renders
   * the view once more, which also shows what changed in the scene since the
   * last frame. Before the first frame, and when no renderer drew in the last
   * one, that image is transparent black.
   */
  getPixelsAsync(): Promise<IWebGPUPixels>;

  /**
   * Create a hardware selector bound to this render window.
   */
  createSelector(): any;

  /**
   * Sets the pixel width and height of the rendered image, and fires the
   * windowResizeEvent when they changed.
   * @param {Vector2} size
   */
  setSize(size: Vector2): boolean;

  /**
   * @param {Number} x
   * @param {Number} y
   */
  setSize(x: number, y: number): boolean;

  /**
   */
  getSize(): Vector2;

  /**
   */
  getSizeByReference(): Vector2;

  /**
   * @param {Vector2} size
   */
  setSizeFrom(size: Vector2): void;

  /**
   * Get the command encoder of the frame being built.
   */
  getCommandEncoder(): Nullable<GPUCommandEncoder>;

  /**
   * Get the information of the last device loss, or null when the device was
   * never lost or was reacquired.
   */
  getDeviceLostInfo(): Nullable<GPUDeviceLostInfo>;

  /**
   * Get the device this render window renders with.
   */
  getDevice(): Nullable<vtkWebGPUDevice>;

  /**
   * Get the log that measures the GPU time of the render passes of each
   * frame. Logging is disabled by default.
   */
  getRenderTimer(): vtkWebGPURenderTimerLog;

  /**
   * Get the timer that reports the GPU time of each render pass of this
   * render window. It always exists, is disabled by default, and reports
   * through `isSupported()` whether the device can time passes.
   */
  getFrameTimer(): vtkWebGPUFrameTimer;

  /**
   * Reduced image pixels per canvas pixel, per axis, of the passes in
   * progress; `[1, 1]` outside a forward pass with an image reduction
   * factor above 1. Renderers read it through
   * `vtkWebGPURenderer.getRenderScale()`.
   */
  getActiveRenderScale(): Vector2;

  /**
   * Set by the forward pass around its traversal. It does not modify the
   * render window. Reduce the image with
   * `vtkWebGPUForwardPass.setImageReductionFactor`.
   * @param {Vector2} scale
   */
  setActiveRenderScale(scale: Vector2): void;

  /**
   * Get the configuration that supplies the adapter and device.
   */
  getWebGPUConfiguration(): vtkWebGPUConfiguration;

  /**
   * Set the configuration before initialization. Passing null creates an
   * internally owned configuration.
   */
  setWebGPUConfiguration(
    configuration: Nullable<vtkWebGPUConfiguration>
  ): boolean;

  /**
   * Get the texture format the canvas context is configured with.
   */
  getPresentationFormat(): Nullable<GPUTextureFormat>;

  /**
   * Get the number of samples per pixel.
   */
  getMultiSample(): 1 | 4;

  /**
   * Set the number of samples per pixel. Supported values are 1 and 4.
   */
  setMultiSample(count: 1 | 4): boolean;

  /**
   * Whether the background image is attached to the container.
   */
  getUseBackgroundImage(): boolean;

  /**
   */
  getXrSupported(): boolean;

  /**
   * Whether the device and the canvas context are ready.
   */
  getInitialized(): boolean;

  /**
   * @param {Boolean} initialized
   */
  setInitialized(initialized: boolean): boolean;

  /**
   * Get the WebGPU context of the canvas.
   */
  getContext(): Nullable<GPUCanvasContext>;

  /**
   * @param {GPUCanvasContext} context
   */
  setContext(context: Nullable<GPUCanvasContext>): boolean;

  /**
   * Get the canvas rendered into.
   */
  getCanvas(): Nullable<HTMLCanvasElement>;

  /**
   * @param {HTMLCanvasElement} canvas
   */
  setCanvas(canvas: Nullable<HTMLCanvasElement>): boolean;

  /**
   * Get the render passes traversed on every render.
   */
  getRenderPasses(): vtkRenderPass[];

  /**
   * @param {vtkRenderPass[]} renderPasses
   */
  setRenderPasses(renderPasses: vtkRenderPass[]): boolean;

  /**
   * Whether the image ready event fires once the frame is done.
   */
  getNotifyStartCaptureImage(): boolean;

  /**
   * @param {Boolean} notifyStartCaptureImage
   */
  setNotifyStartCaptureImage(notifyStartCaptureImage: boolean): boolean;

  /**
   * Get the CSS cursor of the container.
   */
  getCursor(): string;

  /**
   * @param {String} cursor
   */
  setCursor(cursor: string): boolean;

  /**
   * Whether the canvas is hidden.
   */
  getUseOffScreen(): boolean;

  /**
   * @param {Boolean} useOffScreen
   */
  setUseOffScreen(useOffScreen: boolean): boolean;

  /**
   * Call any registered callbacks with the captured image URL.
   * @param {String} imageURL
   */
  invokeImageReady(imageURL: string): void;

  /**
   * Register a callback to be called whenever a captured image becomes ready.
   * @param callback
   */
  onImageReady(
    callback: (imageURL: string) => any,
    priority?: number
  ): vtkSubscription;

  /**
   * Call any registered callbacks once the device and the context are ready.
   */
  invokeInitialized(): void;

  /**
   * Register a callback to be called once the device and the context are
   * ready. Each initialization calls it once: again only after
   * releaseGraphicsResources() or a device loss. A callback registered when
   * the render window is already initialized is called after its next frame or
   * the next call of initialize().
   * @param callback
   */
  onInitialized(callback: () => any, priority?: number): vtkSubscription;

  /**
   * Get how new render pipelines are compiled: 'sync' (the default) or
   * 'async'.
   */
  getPipelineCompileMode(): WebGPUPipelineCompileMode;

  /**
   * Choose how the mappers of this view compile render pipelines they have
   * not used before.
   *
   * 'sync' (the default) creates a pipeline with createRenderPipeline when
   * it is first needed, and the frame that needs it draws it, waiting for
   * the compilation on the GPU timeline.
   *
   * 'async' creates it with createRenderPipelineAsync. Until the pipeline is
   * ready, the frames leave out the draws that need it and render everything
   * else. When the last pending pipeline is ready, the view calls its
   * pipelinesReady callbacks, so that the application renders again:
   *
   * ```js
   * view.setPipelineCompileMode('async');
   * view.onPipelinesReady(() => renderWindow.render());
   * ```
   *
   * This covers every mapper built on vtkWebGPUSimpleMapper that draws for
   * a renderer, which includes the polydata (cell array), point Gaussian,
   * point sprite and image mappers. Passes that draw full screen quads, and
   * selection renders, always compile synchronously. Pipelines are cached
   * by the device, so render windows sharing a configuration share them.
   * A pipeline that is compiling keeps compiling after a switch back to
   * 'sync'.
   * @param {WebGPUPipelineCompileMode} mode
   * @returns true if the value changed
   */
  setPipelineCompileMode(mode: WebGPUPipelineCompileMode): boolean;

  /**
   * Register a callback called when the pipelines compiling in the
   * background for this view's device have all finished, successfully or
   * not. A render after it draws everything whose pipeline compiled. A
   * failed compilation is reported with vtkErrorMacro and is not retried.
   * @param callback
   * @param priority
   */
  onPipelinesReady(callback: () => any, priority?: number): vtkSubscription;

  /**
   * Call the pipelinesReady callbacks.
   */
  invokePipelinesReady(): void;

  /**
   * Call any registered callbacks with the reason the device was lost.
   * @param {IWebGPUDeviceLostEvent} event
   */
  invokeDeviceLost(event: IWebGPUDeviceLostEvent): void;

  /**
   * Register a callback to be called whenever the device is lost.
   * @param callback
   */
  onDeviceLost(
    callback: (event: IWebGPUDeviceLostEvent) => any,
    priority?: number
  ): vtkSubscription;

  /**
   * Call any registered callbacks whenever setSize() changes the size.
   * @param {IWebGPUWindowResizeEvent} size
   */
  invokeWindowResizeEvent(size: IWebGPUWindowResizeEvent): void;

  /**
   * Register a callback to be called whenever setSize() changes the size.
   * @param callback
   */
  onWindowResizeEvent(
    callback: (size: IWebGPUWindowResizeEvent) => any,
    priority?: number
  ): vtkSubscription;
}

/**
 * Method used to decorate a given object (publicAPI+model) with vtkWebGPURenderWindow characteristics.
 *
 * @param publicAPI object on which methods will be bounds (public)
 * @param model object on which data structure will be bounds (protected)
 * @param {IWebGPURenderWindowInitialValues} [initialValues] (default: {})
 */
export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IWebGPURenderWindowInitialValues
): void;

/**
 * Method used to create a new instance of vtkWebGPURenderWindow.
 * @param {IWebGPURenderWindowInitialValues} [initialValues] for pre-setting some of its content
 */
export function newInstance(
  initialValues?: IWebGPURenderWindowInitialValues
): vtkWebGPURenderWindow;

/**
 * WebGPU rendering window
 *
 * vtkWebGPURenderWindow is designed to view/render a vtkRenderWindow with the
 * WebGPU backend. It owns the canvas, the adapter and the device, and it
 * reacquires them when the device is lost.
 */
export declare const vtkWebGPURenderWindow: {
  newInstance: typeof newInstance;
  extend: typeof extend;
};
export default vtkWebGPURenderWindow;
