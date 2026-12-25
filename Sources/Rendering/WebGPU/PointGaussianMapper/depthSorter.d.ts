import vtkWebGPUBuffer from '../Buffer';
import vtkWebGPUDevice from '../Device';

/**
 * Device-owned workspace whose resources may be validated before publication.
 * maxScratchBytes bounds one workspace. While a workspace grows, the previous
 * one stays alive until the new one has produced an order, so the transient
 * total can reach the sum of the two.
 * A sorter holds one order. Its parameters are queue writes, so it can sort
 * once per submission.
 */
export interface GaussianDepthSorter {
  getDevice(): vtkWebGPUDevice;
  getDeviceGeneration(): number;
  /**
   * Returns true when buffers and bind groups are ready. The factory callback
   * signals progress, and callers retry until ready or an error is thrown.
   * keyBits must match the gpuSort.keyBits the workspace is published with.
   */
  prepare(
    tupleBuffer: GPUBuffer,
    count: number,
    rangeCount: number,
    pageCount: number,
    maxScratchBytes: number,
    keyBits?: 16 | 24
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
    options?: {
      maxScratchBytes?: number;
      keyBits?: 16 | 24;
      keyMapping?: 'log' | 'reciprocal';
      /** Eye distances covered by quantized keys; required with keyBits. */
      distanceRange?: [number, number] | null;
      /** Copy the nearest distance back for getNearestDistance(). */
      readNearest?: boolean;
      /**
       * Forget the nearest distance, for a sort of other splats. Without it,
       * only the eye may have changed since the last sort.
       */
      forgetNearest?: boolean;
    }
  ): vtkWebGPUBuffer | null;
  /** Inspect sort failures. Recreate the sorter after device loss. */
  getFailure(): string | null | undefined;
  /** Bytes of the live workspaces, both of them while one grows. */
  getScratchBytes(): number;
  /**
   * Distance from the eye of the last sort to the nearest splat center, or null
   * before the first readback that readNearest requested completes. After a
   * sort that was not measured, because an earlier readback was under way, it
   * is a lower bound: the earlier distance less the movement of the eye.
   */
  getNearestDistance(): number | null;
  release(): void;
}

/**
 * Sort workspace bytes for a count of splats, compact ranges and pages.
 * keyBits selects quantized keys (16 or 24) or exact keys (undefined).
 * Hosts that prepare their own sorter use it to choose maxScratchBytes.
 */
export function getDepthSortScratchBytes(
  device: vtkWebGPUDevice,
  count: number,
  rangeCount: number,
  pageCount: number,
  keyBits?: 16 | 24
): number;

export function createDepthSorter(
  device: vtkWebGPUDevice,
  onSettled: () => void
): GaussianDepthSorter;
