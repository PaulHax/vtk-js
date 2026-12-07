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
   * Time the render passes that begin on this command encoder until the next
   * markFrame(). The render window sets it for each frame.
   * @param {GPUCommandEncoder} commandEncoder
   */
  setCommandEncoder(commandEncoder: Nullable<GPUCommandEncoder>): void;
}

/**
 * Get the timestampWrites for a render pass that begins on commandEncoder, or
 * undefined when no render timer log times that encoder. vtkWebGPURenderEncoder
 * adds them to each render pass.
 * @param {GPUCommandEncoder} commandEncoder
 * @param {String} name The name of the pass event
 */
export function getTimestampWrites(
  commandEncoder: GPUCommandEncoder,
  name: Nullable<string>
): GPURenderPassTimestampWrites | undefined;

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
 * WebGPU writes timestamps only at the beginning and end of render passes.
 * Each render pass is an event named after its encoder's label, inside the
 * event that is open when the pass begins. Every render is an event named
 * `vtkRenderWindow::Render`. An event that is not a pass spans the passes
 * it contains, and an event that contains no pass is left out of the frame.
 *
 * The render window ends each frame before it submits the frame's commands,
 * so a frame is ready once the GPU has done that work, without another
 * render. A frame with more passes than the timer has queries for is
 * dropped, and the next frames get enough queries.
 *
 * Browsers can quantize timestamps. Chrome rounds them to 100 microseconds
 * unless its WebGPU developer features are enabled, so a short pass can
 * last 0.
 */
export declare const vtkWebGPURenderTimerLog: {
  newInstance: typeof newInstance;
  extend: typeof extend;
  getTimestampWrites: typeof getTimestampWrites;
};
export default vtkWebGPURenderTimerLog;
