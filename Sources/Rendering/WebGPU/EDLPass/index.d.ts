import {
  IRenderPassInitialValues,
  vtkRenderPass,
} from '../../SceneGraph/RenderPass';
import { WebGPUPostOpaquePassViews } from '../ForwardPass';
import vtkWebGPURenderer from '../Renderer';
import vtkWebGPURenderWindow from '../RenderWindow';

export type IWebGPUEDLPassInitialValues = IRenderPassInitialValues & {
  /** Contrast multiplier (default 1). */
  strength?: number;
  /** Canvas pixels per step (default 1). */
  radius?: number;
  /** Four axial taps or eight with diagonals (default). */
  neighbourCount?: 4 | 8;
};

export type vtkWebGPUEDLPass = Omit<vtkRenderPass, 'traverse'> & {
  /** Darken opaque pixels near closer surfaces. */
  traverse(
    rendererNode: vtkWebGPURenderer,
    renderNode: vtkWebGPURenderWindow,
    gpuViews: WebGPUPostOpaquePassViews
  ): void;

  /** Set contrast to zero to skip the pass. */
  setStrength(strength: number): boolean;

  getStrength(): number;

  /**
   * Measure radius in canvas pixels, with a floor of one rendered
   * pixel.
   */
  setRadius(sampleRadius: number): boolean;

  getRadius(): number;

  /**
   * Choose 4 or 8 directions. Invalid values leave the
   * previous setting intact.
   */
  setNeighbourCount(count: 4 | 8): boolean;

  getNeighbourCount(): 4 | 8;

  /** Drop device resources. The next draw recreates them. */
  releaseGraphicsResources(): void;
};

/** Extend a render pass with EDL. */
export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IWebGPUEDLPassInitialValues
): void;

/** Create a depth shading pass. */
export function newInstance(
  initialValues?: IWebGPUEDLPassInitialValues
): vtkWebGPUEDLPass;

/**
 * Register this pass with vtkWebGPUForwardPass.setPostOpaquePasses
 * to shade opaque surfaces before blending.
 */
export declare const vtkWebGPUEDLPass: {
  newInstance: typeof newInstance;
  extend: typeof extend;
};
export default vtkWebGPUEDLPass;
