import vtkWebGPUBuffer from '../Buffer';
import vtkWebGPUDevice from '../Device';

/** Device-owned workspace whose resources may be validated before publication. */
export interface GaussianDepthSorter {
  getDevice(): vtkWebGPUDevice;
  getDeviceGeneration(): number;
  /**
   * Returns true when buffers and bind groups are ready. The factory callback
   * signals progress, and callers retry until ready or an error is thrown.
   */
  prepare(
    tupleBuffer: GPUBuffer,
    count: number,
    rangeCount: number,
    pageCount: number,
    maxScratchBytes: number
  ): boolean;
  encode(
    encoder: GPUCommandEncoder,
    tupleBuffer: GPUBuffer,
    count: number,
    pageTuples: number,
    ranges: Uint32Array,
    translations: Float32Array,
    matrix: ArrayLike<number>,
    anchorToEye: ArrayLike<number>,
    options?: { maxScratchBytes?: number }
  ): vtkWebGPUBuffer | null;
  getFailure(): string | null | undefined;
  getScratchBytes(): number;
  release(): void;
}

export function createDepthSorter(
  device: vtkWebGPUDevice,
  onSettled: () => void
): GaussianDepthSorter;
