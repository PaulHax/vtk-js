/// <reference types="@webgpu/types" />

import { vtkObject, vtkSubscription } from '../../../interfaces';
import { Nullable } from '../../../types';
import vtkWebGPUDevice from '../Device';

/**
 * The GPU time of one render pass.
 */
export type WebGPUPassTime = {
  /**
   * The label of the render encoder that began the pass, for example
   * 'OpaquePass', 'translucentRender', 'translucentFinal' or
   * 'forwardPassBlit'. A pass without a label is called 'renderPass'.
   */
  label: string;

  /**
   * Milliseconds between the beginning and the end of the pass on the GPU.
   * Never negative. Browsers can quantize timestamps, Chrome to 100
   * microseconds unless its WebGPU developer features are enabled, so a
   * short pass can read 0.
   */
  ms: number;
};

/**
 * The GPU times of the render passes of one frame.
 */
export type WebGPUFrameTimes = {
  /**
   * The value of `getFrameId()` just after the frame was rendered.
   */
  frameId: number;

  /**
   * One entry per render pass, in the order the passes began.
   */
  passes: WebGPUPassTime[];

  /**
   * The sum of the pass times. GPU work outside render passes, and idle time
   * between passes, is not included.
   */
  totalMs: number;
};

export interface IWebGPUFrameTimerInitialValues {
  device?: Nullable<vtkWebGPUDevice>;
  enabled?: boolean;
}

export interface vtkWebGPUFrameTimer extends vtkObject {
  /**
   * Tell if the device of the render window supports timing. This is false
   * before the render window has a device, and when the device lacks the
   * 'timestamp-query' feature. An enabled timer on an unsupported device
   * times nothing and delivers nothing.
   */
  isSupported(): boolean;

  /**
   * Tell if the timer is enabled.
   */
  getEnabled(): boolean;

  /**
   * Enable or disable timing. The timer is disabled by default and then
   * allocates no GPU resources and adds nothing to render passes. Disabling
   * releases those resources, and results of frames still in flight are not
   * delivered.
   * @param {Boolean} enabled
   * @returns true if the value changed
   */
  setEnabled(enabled: boolean): boolean;

  /**
   * Get the id of the frame rendered last. It increases by one with each
   * render of the view, whether the timer is enabled or not.
   */
  getFrameId(): number;

  /**
   * Get the number of frames that were rendered while the timer was enabled
   * on a supported device and whose times will never be delivered. This
   * happens when every readback buffer still waits for the results of
   * earlier frames, because rendering never waits for them. It also happens
   * once when a frame has more render passes than the timer can hold; the
   * timer then grows for the following frames, which loses the frames still
   * in flight. Frames in flight are lost the same way when the timer is
   * disabled, when its resources are released and when the device changes.
   * A frame that begins no render pass counts too.
   */
  getDroppedFrameCount(): number;

  /**
   * Get the last delivered frame times, or null before the first delivery.
   */
  getLatestFrameTimes(): Nullable<WebGPUFrameTimes>;

  /**
   * Register a callback that receives the GPU times of each timed frame.
   *
   * Results arrive asynchronously, typically one or two frames after the
   * frame they describe, once the GPU has finished it. Frame ids only
   * increase from one delivery to the next. Frames that were dropped, or that
   * completed after a newer frame was delivered, are skipped.
   * @param callback
   * @param priority
   */
  onFrameTimes(
    callback: (frameTimes: WebGPUFrameTimes) => any,
    priority?: number
  ): vtkSubscription;

  /**
   * Call the frameTimes callbacks.
   * @param {WebGPUFrameTimes} frameTimes
   */
  invokeFrameTimes(frameTimes: WebGPUFrameTimes): void;

  /**
   * Get the device the timer allocates its resources on.
   */
  getDevice(): Nullable<vtkWebGPUDevice>;

  /**
   * Set the device the timer allocates its resources on. The render window
   * that owns the timer sets it.
   * @param {vtkWebGPUDevice} device
   */
  setDevice(device: Nullable<vtkWebGPUDevice>): boolean;

  /**
   * Start a frame. The render window that owns the timer calls this before it
   * traverses its render passes.
   */
  beginFrame(): void;

  /**
   * Time the render passes that begin on this command encoder during the
   * current frame. The render window that owns the timer calls this when it
   * creates the command encoder of the frame.
   * @param {GPUCommandEncoder} commandEncoder
   */
  attachCommandEncoder(commandEncoder: GPUCommandEncoder): void;

  /**
   * Finish the current frame: resolve its timestamps into the command
   * encoder, and read them back after the next submit on the device. The
   * render window that owns the timer calls this just before it submits.
   * @param {GPUCommandEncoder} commandEncoder
   */
  endFrame(commandEncoder: Nullable<GPUCommandEncoder>): void;

  /**
   * Destroy the query set and the buffers of the timer. The timer allocates
   * new ones on the next timed frame.
   */
  releaseGraphicsResources(): void;
}

/**
 * Get the `timestampWrites` for a render pass that begins on a command
 * encoder, or undefined when that encoder does not record a timed frame.
 * vtkWebGPURenderEncoder calls this when it begins its pass.
 * @param {GPUCommandEncoder} commandEncoder
 * @param {String} label the label reported for the pass
 */
export function getTimestampWrites(
  commandEncoder: GPUCommandEncoder,
  label: Nullable<string>
): GPURenderPassTimestampWrites | undefined;

/**
 * Method used to decorate a given object (publicAPI+model) with
 * vtkWebGPUFrameTimer characteristics.
 *
 * @param publicAPI object on which methods will be bounds (public)
 * @param model object on which data structure will be bounds (protected)
 * @param {IWebGPUFrameTimerInitialValues} [initialValues] (default: {})
 */
export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IWebGPUFrameTimerInitialValues
): void;

/**
 * Method used to create a new instance of vtkWebGPUFrameTimer.
 * @param {IWebGPUFrameTimerInitialValues} [initialValues] for pre-setting some of its content
 */
export function newInstance(
  initialValues?: IWebGPUFrameTimerInitialValues
): vtkWebGPUFrameTimer;

/**
 * vtkWebGPUFrameTimer measures the GPU time of each render pass of a WebGPU
 * render window with timestamp queries. Get it with
 * `vtkWebGPURenderWindow.getFrameTimer()`.
 *
 * It is meant for code that must read GPU time rather than CPU time, such as
 * benchmarks. Rendering never waits for results: a small ring of readback
 * buffers is mapped asynchronously, and a frame is not timed when every
 * buffer is still in use.
 *
 * The device must have the 'timestamp-query' feature. vtkWebGPUConfiguration
 * requests it by default when the adapter supports it.
 *
 * @example
 * ```js
 * const timer = view.getFrameTimer();
 * timer.setEnabled(true);
 * const subscription = timer.onFrameTimes(({ frameId, passes, totalMs }) => {
 *   console.log(frameId, totalMs, passes.map((p) => `${p.label} ${p.ms}`));
 * });
 * renderWindow.render();
 * ```
 */
export declare const vtkWebGPUFrameTimer: {
  newInstance: typeof newInstance;
  extend: typeof extend;
  getTimestampWrites: typeof getTimestampWrites;
};

export default vtkWebGPUFrameTimer;
