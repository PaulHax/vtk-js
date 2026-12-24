/// <reference types="@webgpu/types" />

import { Nullable } from '../../../types';
import {
  IRenderTimerLogInitialValues,
  vtkRenderTimerLog,
} from '../../Core/RenderTimerLog';
import vtkWebGPUDevice from '../Device';

export interface IWebGPURenderTimerLogInitialValues extends IRenderTimerLogInitialValues {}

export interface vtkWebGPURenderTimerLog extends vtkRenderTimerLog {
  /**
   * Get whether the device has the feature `timestamp-query`.
   * vtkWebGPUConfiguration requests it when the adapter offers it.
   */
  isSupported(): boolean;

  /**
   * Get the device whose render passes are timed.
   */
  getDevice(): Nullable<vtkWebGPUDevice>;

  /**
   * Set the device whose render passes are timed. The render window sets it.
   * @param {vtkWebGPUDevice} device
   */
  setDevice(device: Nullable<vtkWebGPUDevice>): boolean;

  /**
   * Time the render passes that begin on this command encoder inside an
   * event. The render window calls it for each command encoder that it
   * creates.
   * @param {GPUCommandEncoder} commandEncoder
   */
  setCommandEncoder(commandEncoder: GPUCommandEncoder): void;
}

/**
 * Get the timestampWrites for a render pass that begins on commandEncoder, or
 * undefined when no render timer log times that pass. vtkWebGPURenderEncoder
 * adds them to each render pass.
 * @param {GPUCommandEncoder} commandEncoder
 * @param {String} name The name of the pass event
 */
export function getTimestampWrites(
  commandEncoder: GPUCommandEncoder,
  name: Nullable<string>
): GPURenderPassTimestampWrites | undefined;

/**
 * Add the commands that read back the times of the passes on commandEncoder.
 * vtkWebGPUDevice calls it right before it submits the encoder.
 * @param {GPUCommandEncoder} commandEncoder
 */
export function resolveTimestamps(commandEncoder: GPUCommandEncoder): void;

/**
 * Method used to decorate a given object (publicAPI+model) with
 * vtkWebGPURenderTimerLog characteristics.
 *
 * @param publicAPI object on which methods will be bounds (public)
 * @param model object on which data structure will be bounds (protected)
 * @param {IWebGPURenderTimerLogInitialValues} [initialValues] (default: {})
 */
export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IWebGPURenderTimerLogInitialValues
): void;

/**
 * Method used to create a new instance of vtkWebGPURenderTimerLog.
 * @param {IWebGPURenderTimerLogInitialValues} [initialValues] for pre-setting some of its content
 */
export function newInstance(
  initialValues?: IWebGPURenderTimerLogInitialValues
): vtkWebGPURenderTimerLog;

/**
 * vtkWebGPURenderTimerLog is the WebGPU implementation of vtkRenderTimerLog,
 * given by vtkWebGPURenderWindow.getRenderTimer().
 *
 * The log times the render passes that vtkWebGPURenderEncoder begins, and no
 * other work, such as compute passes and copies. Each render pass is an event
 * named after its encoder's label, inside the event that is open when the
 * pass begins. An event that is not a pass spans the passes that it contains,
 * and an event that contains no pass is left out of the frame.
 *
 * Every render is a frame of its own with one event, named
 * `vtkRenderWindow::Render`. It is ready once the GPU has done that work,
 * without another render. A render that throws gives no frame.
 *
 * A pass that begins outside an event is not timed. The passes of
 * vtkWebGPUHardwareSelector are therefore timed only on request:
 *
 * ```js
 * const event = timer.startScopedEvent('Pick');
 * const selection = selector.selectAsync(renderer, x, y, x, y);
 * event.stop();
 * timer.markFrame();
 * ```
 *
 * A command encoder has times for its first 2048 render passes, because
 * WebGPU limits the size of a query set.
 *
 * Browsers can quantize timestamps. Chrome rounds them to 100 microseconds
 * unless its WebGPU developer features are enabled, so a short pass can
 * last 0.
 */
export declare const vtkWebGPURenderTimerLog: {
  newInstance: typeof newInstance;
  extend: typeof extend;
  getTimestampWrites: typeof getTimestampWrites;
  resolveTimestamps: typeof resolveTimestamps;
};
export default vtkWebGPURenderTimerLog;
