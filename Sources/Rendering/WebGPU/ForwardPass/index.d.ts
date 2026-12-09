import { Nullable } from '../../../types';
import {
  IRenderPassInitialValues,
  vtkRenderPass,
} from '../../SceneGraph/RenderPass';
import vtkWebGPURenderEncoder from '../RenderEncoder';
import vtkWebGPURenderer from '../Renderer';
import vtkWebGPURenderWindow from '../RenderWindow';
import vtkWebGPUOpaquePass from '../OpaquePass';
import vtkWebGPUOrderIndependentTranslucentPass from '../OrderIndependentTranslucentPass';
import vtkWebGPUSourceOverTranslucentPass from '../SourceOverTranslucentPass';
import vtkWebGPUVolume from '../Volume';
import { vtkWebGPUVolumePass } from '../VolumePass';

type WebGPUTranslucentPass =
  | vtkWebGPUOrderIndependentTranslucentPass
  | vtkWebGPUSourceOverTranslucentPass;

export interface IWebGPUForwardPassInitialValues extends IRenderPassInitialValues {
  opaqueActorCount?: number;
  translucentActorCount?: number;
  volumes?: Nullable<vtkWebGPUVolume[]>;
  opaqueRenderEncoder?: Nullable<vtkWebGPURenderEncoder>;
  opaquePass?: vtkWebGPUOpaquePass;
  translucentPass?: Nullable<WebGPUTranslucentPass>;
  volumePass?: Nullable<vtkWebGPUVolumePass>;
  /** See `setImageReductionFactor`. Default 1. */
  imageReductionFactor?: number;
}

export interface vtkWebGPUForwardPass extends vtkRenderPass {
  /**
   * Render every layer of every drawn renderer of the render window: query
   * the actors, run the opaque pass, then the translucent and volume passes
   * when the renderer holds any, and blit the result into the swap chain.
   *
   * @param {vtkWebGPURenderWindow} viewNode The render window view node.
   * @param parent (default: null)
   */
  traverse(viewNode: vtkWebGPURenderWindow, parent?: any): void;

  /**
   * Render a reduced image and magnify it to the canvas in the final blit,
   * to shade fewer pixels without changing what is drawn.
   *
   * The factor divides the canvas size: 2 renders a quarter of the pixels.
   * It is clamped to [1, 4] and may be fractional. Each frame renders into
   * the top left `ceil(canvas width / factor)` by
   * `ceil(canvas height / factor)` pixels (`getReducedImageSize()`) of the
   * attachments, which keep the canvas size, so changing the factor
   * reallocates nothing. The blit magnifies that image with linear
   * filtering, clamped to the texel centers of each renderer's rectangle.
   * At 1 rendering is unchanged.
   *
   * Sizes given in pixels, such as point sizes, Gaussian footprints, screen
   * dilation, minimum pixel radii and line widths, are canvas pixels: a
   * point of 4 pixels covers the same part of the canvas at any factor, and
   * the `viewportSize` and `viewportOrigin` uniforms stay in canvas pixels.
   * Lines without a width and other one-pixel rasterization become one
   * reduced image pixel wide. Hardware selection renders its own full size
   * targets and is unaffected. The factor applies only when this pass writes
   * the final image, not when a parent pass captures its output.
   *
   * @param {Number} factor The canvas size divided by the rendered size.
   * @returns {Boolean} true when the factor changed.
   */
  setImageReductionFactor(factor: number): boolean;

  /**
   * Get the factor set with `setImageReductionFactor`.
   */
  getImageReductionFactor(): number;

  /**
   * The canvas size `[width, height]` at the last frame this pass rendered.
   */
  getFullImageSize(): [number, number];

  /**
   * The size `[width, height]` of the image the last frame rendered, before
   * the final blit magnified it: equal to `getFullImageSize()` at a factor
   * of 1.
   */
  getReducedImageSize(): [number, number];

  /**
   * Blit the opaque pass color texture into the current swap chain texture,
   * inside the renderer viewport. The first blit of a frame clears the whole
   * texture to transparent black first (`beginPresentationWrite` of the
   * render window), so the area outside every renderer viewport is
   * transparent. To give it a color, add a renderer on layer 0 that covers
   * the window, drawn first, with that background, as in VTK.
   *
   * @param {vtkWebGPURenderWindow} viewNode The render window view node.
   * @param {vtkWebGPURenderer} renNode The renderer view node, used for its
   * scissor and viewport.
   */
  finalPass(viewNode: vtkWebGPURenderWindow, renNode: vtkWebGPURenderer): void;

  /**
   * Create the render encoder, sampler and full screen quad the final blit is
   * drawn with.
   *
   * @param {vtkWebGPURenderWindow} viewNode The render window view node.
   */
  createFinalBlitEncoder(viewNode: vtkWebGPURenderWindow): void;

  /**
   * Count one opaque actor for the current query pass, and return the count
   * before the increment.
   */
  incrementOpaqueActorCount(): number;

  /**
   * Count one translucent actor for the current query pass, and return the
   * count before the increment.
   */
  incrementTranslucentActorCount(): number;

  /**
   * Add a volume view node to the list the volume pass renders.
   * @param {vtkWebGPUVolume} volume The volume view node to render.
   */
  addVolume(volume: vtkWebGPUVolume): void;

  /**
   * Release the delegate passes and everything the final blit owns.
   */
  releaseGraphicsResources(): void;

  /**
   * Get the opaque pass, or `undefined` before the first traversal.
   */
  getOpaquePass(): vtkWebGPUOpaquePass | undefined;

  /**
   * Set the opaque pass.
   */
  setOpaquePass(opaquePass: vtkWebGPUOpaquePass): boolean;

  /**
   * Get the translucent pass, or `null` while no renderer has held any
   * translucent actor.
   */
  getTranslucentPass(): Nullable<WebGPUTranslucentPass>;

  /**
   * Set the translucent pass.
   */
  setTranslucentPass(translucentPass: WebGPUTranslucentPass): boolean;

  /**
   * Get the volume pass, or `null` while no renderer has held any volume.
   */
  getVolumePass(): Nullable<vtkWebGPUVolumePass>;

  /**
   * Set the volume pass.
   */
  setVolumePass(volumePass: vtkWebGPUVolumePass): boolean;
}

/**
 * Method used to decorate a given object (publicAPI+model) with vtkWebGPUForwardPass characteristics.
 *
 * @param publicAPI object on which methods will be bounds (public)
 * @param model object on which data structure will be bounds (protected)
 * @param {IWebGPUForwardPassInitialValues} [initialValues] (default: {})
 */
export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IWebGPUForwardPassInitialValues
): void;

/**
 * Method used to create a new instance of vtkWebGPUForwardPass.
 * @param {IWebGPUForwardPassInitialValues} [initialValues] for pre-setting some of its content
 */
export function newInstance(
  initialValues?: IWebGPUForwardPassInitialValues
): vtkWebGPUForwardPass;

/**
 * vtkWebGPUForwardPass implements a forward rendering pipeline. Every layer of
 * every drawn renderer is rendered opaque first, into an offscreen color and
 * depth texture, so that the translucent and volume passes can be composited
 * against a valid z-buffer before the result is blitted into the swap chain.
 */
export declare const vtkWebGPUForwardPass: {
  newInstance: typeof newInstance;
  extend: typeof extend;
};
export default vtkWebGPUForwardPass;
