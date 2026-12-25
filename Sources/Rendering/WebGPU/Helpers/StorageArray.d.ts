/// <reference types="@webgpu/types" />

import { Nullable } from '../../../types';
import { IWebGPUBindable } from '../BindGroup';
import vtkWebGPUBuffer from '../Buffer';
import vtkWebGPUDevice from '../Device';

/**
 * A read only storage array whose bind group changes when its buffer changes.
 */
export type WebGPUStorageArray = IWebGPUBindable & {
  getLabel(): string;
  getBuffer(): Nullable<vtkWebGPUBuffer>;
  setBuffer(buffer: Nullable<vtkWebGPUBuffer>): void;
};

/**
 * Create a storage binding read by the shader as array<elementType>.
 */
export function newStorageArray(
  label: string,
  elementType: string
): WebGPUStorageArray;

/**
 * Write data at the start of the array's buffer, or bind a new buffer holding
 * the data when it does not fit.
 */
export function setStorageArrayData(
  device: vtkWebGPUDevice,
  storage: WebGPUStorageArray,
  data: ArrayBufferView
): void;

/** Destroy the array's buffer and unbind it. */
export function releaseStorageArray(storage: WebGPUStorageArray): void;

/** The size in bytes of the largest storage buffer that a shader can bind. */
export function getStorageBufferLimit(device: vtkWebGPUDevice): number;

declare const vtkWebGPUStorageArray: {
  newStorageArray: typeof newStorageArray;
  setStorageArrayData: typeof setStorageArrayData;
  releaseStorageArray: typeof releaseStorageArray;
  getStorageBufferLimit: typeof getStorageBufferLimit;
};
export default vtkWebGPUStorageArray;
