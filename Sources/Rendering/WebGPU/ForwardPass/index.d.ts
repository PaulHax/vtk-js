import { Nullable } from '../../../types';
import {
  IRenderPassInitialValues,
  vtkRenderPass,
} from '../../SceneGraph/RenderPass';
import vtkRenderer from '../../Core/Renderer';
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

/**
 * A pass the forward pass runs for one renderer before its opaque pass. Any
 * vtkRenderPass, or a plain object, with this shape fits.
 */
export type WebGPUPreOpaquePass = {
  /**
   * Encode work for the renderer into the frame's command encoder.
   *
   * @param {vtkWebGPURenderer} renNode The renderer view node.
   * @param {vtkWebGPURenderWindow} viewNode The render window view node.
   */
  traverse(renNode: vtkWebGPURenderer, viewNode: vtkWebGPURenderWindow): void;

  /**
   * Called from the forward pass's releaseGraphicsResources.
   */
  releaseGraphicsResources?(): void;

  /**
   * A pass that reports itself deleted is not released.
   */
  isDeleted?(): boolean;
};

export interface IWebGPUForwardPassInitialValues extends IRenderPassInitialValues {
  opaqueActorCount?: number;
  translucentActorCount?: number;
  volumes?: Nullable<vtkWebGPUVolume[]>;
  opaqueRenderEncoder?: Nullable<vtkWebGPURenderEncoder>;
  opaquePass?: vtkWebGPUOpaquePass;
  translucentPass?: Nullable<WebGPUTranslucentPass>;
  volumePass?: Nullable<vtkWebGPUVolumePass>;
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
   * Blit the opaque pass color texture into the current swap chain texture.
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
   * Release the delegate passes, the pre-opaque passes and everything the
   * final blit owns. The pre-opaque passes stay set.
   */
  releaseGraphicsResources(): void;

  /**
   * Get the passes run before the opaque pass of the given renderer. Returns
   * an empty array when none are set.
   *
   * @param {vtkRenderer} renderer The renderer.
   */
  getPreOpaquePasses(renderer: vtkRenderer): WebGPUPreOpaquePass[];

  /**
   * Set the passes run, in order, before the opaque pass of the given
   * renderer, in every frame and every layer the renderer is drawn. Each
   * pass's `traverse(renNode, viewNode)` is called after the renderer's
   * camera pass and before its opaque pass, with the frame's command encoder
   * and current canvas texture available from the view node. The passes of
   * other renderers are not called. An empty array removes the passes. The
   * forward pass does not delete the passes.
   *
   * @param {vtkRenderer} renderer The renderer.
   * @param {WebGPUPreOpaquePass[]} [passes] The passes, default none.
   */
  setPreOpaquePasses(
    renderer: vtkRenderer,
    passes?: WebGPUPreOpaquePass[]
  ): boolean;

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
