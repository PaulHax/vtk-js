import { Nullable } from '../../../types';
import {
  IRenderPassInitialValues,
  vtkRenderPass,
} from '../../SceneGraph/RenderPass';
import vtkRenderer from '../../Core/Renderer';
import vtkWebGPURenderEncoder from '../RenderEncoder';
import vtkWebGPURenderer from '../Renderer';
import vtkWebGPURenderWindow from '../RenderWindow';
import vtkWebGPUTextureView from '../TextureView';
import vtkWebGPUOpaquePass from '../OpaquePass';
import vtkWebGPUOrderIndependentTranslucentPass from '../OrderIndependentTranslucentPass';
import vtkWebGPUSourceOverTranslucentPass from '../SourceOverTranslucentPass';
import vtkWebGPUVolume from '../Volume';
import { vtkWebGPUVolumePass } from '../VolumePass';

type WebGPUTranslucentPass =
  | vtkWebGPUOrderIndependentTranslucentPass
  | vtkWebGPUSourceOverTranslucentPass;

type WithOptional<Pass, Members extends keyof Pass> = Omit<Pass, Members> &
  Partial<Pick<Pass, Members>>;

/**
 * An opaque pass. A pass of your own can go without the optional members, but
 * post-opaque passes need `getColorAttachmentTextureView`.
 */
export type WebGPUOpaquePass = WithOptional<
  vtkWebGPUOpaquePass,
  | 'setPreserveMultisampledColor'
  | 'setClearColor'
  | 'getColorAttachmentTextureView'
>;

/** A volume pass. */
export type WebGPUVolumePass = WithOptional<
  vtkWebGPUVolumePass,
  'getRayCastSize'
>;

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

  /** Discard device state when the forward pass releases its resources. */
  releaseGraphicsResources?(): void;

  /** Return true to skip cleanup after deletion. */
  isDeleted?(): boolean;
};

/** Opaque pass outputs. */
export type WebGPUPostOpaquePassViews = {
  /** Resolved color for sampling. */
  colorTextureView: vtkWebGPUTextureView;

  /**
   * Render into this attachment to preserve multisampling. Load it to keep the
   * opaque image. When the view has more than one sample, give
   * `colorTextureView` as the resolve target, or the frame does not show what
   * the pass drew.
   */
  colorAttachmentTextureView: vtkWebGPUTextureView;

  /** Depth shares the color attachment sample count. Sample it while detached. */
  depthTextureView: vtkWebGPUTextureView;
};

/** Runs after opaque drawing and before blending. */
export type WebGPUPostOpaquePass = {
  /** Encode commands for this renderer. */
  traverse(
    rendererNode: vtkWebGPURenderer,
    renderNode: vtkWebGPURenderWindow,
    gpuViews: WebGPUPostOpaquePassViews
  ): void;

  /**
   * Cleanup invokes this hook once per shared pass,
   * including on device loss.
   */
  releaseGraphicsResources?(): void;

  /**
   * Skip the release hook on deleted passes.
   */
  isDeleted?(): boolean;
};

export interface IWebGPUForwardPassInitialValues extends IRenderPassInitialValues {
  opaqueActorCount?: number;
  translucentActorCount?: number;
  volumes?: Nullable<vtkWebGPUVolume[]>;
  opaqueRenderEncoder?: Nullable<vtkWebGPURenderEncoder>;
  opaquePass?: WebGPUOpaquePass;
  translucentPass?: Nullable<WebGPUTranslucentPass>;
  volumePass?: Nullable<WebGPUVolumePass>;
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
   * In a reduced image, a renderer without an opaque background can be drawn
   * on its own, and the canvas joins it with the others. Its transmissive
   * actors then do not show the renderers below, and its emissive splats cover
   * them instead of adding light to them. Without multisampling, it always
   * shares the image with the renderer right before it if both have the same
   * viewport.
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
   * Whether the color texture of the opaque pass holds the whole image of the
   * last frame. It does not after a frame with an image reduction factor above
   * 1, or when some renderers were joined only on the canvas.
   */
  holdsImage(): boolean;

  /**
   * Blit the opaque pass color texture into the current swap chain texture,
   * inside the renderer viewport. The first blit of a frame replaces the whole
   * texture (`beginPresentationWrite` of the render window), so the area
   * outside every renderer viewport is transparent, unless an earlier pass
   * drew on it. To give it a color, add a renderer on layer 0 that covers the
   * window, drawn first, with that background, as in VTK.
   *
   * One blit shows all the renderers that share the color texture. A
   * `finalPass` of your own is called after every renderer, and so is this one
   * when you set an opaque pass.
   *
   * @param {vtkWebGPURenderWindow} viewNode The render window view node.
   * @param {vtkWebGPURenderer} renNode The renderer view node, used for its
   * scissor and viewport.
   */
  finalPass(viewNode: vtkWebGPURenderWindow, renNode: vtkWebGPURenderer): void;

  /**
   * Create the render encoder, sampler and full screen quad the final blit is
   * drawn with. A subclass can change them after it called this method. Other
   * pipeline settings and another fragment shader need a pipeline hash of their
   * own.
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

  /** Drop GPU state and keep the registered passes. */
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
   * and current canvas texture available from the view node. Unless a parent
   * pass captures the image, the canvas holds the renderers below. Only
   * renderers right before this one that have the same viewport and no opaque
   * background can be missing, if this one has none either. A textured
   * background does not count as opaque, because its picture can be
   * translucent. A pass must not change the viewport or the background of its
   * renderer or the sample count of the view, because the frame already depends
   * on them. The passes of other renderers are not called. An empty array
   * removes the passes. The forward pass does not delete the passes.
   *
   * @param {vtkRenderer} renderer The renderer.
   * @param {WebGPUPreOpaquePass[]} [passes] The passes, default none.
   */
  setPreOpaquePasses(
    renderer: vtkRenderer,
    passes?: WebGPUPreOpaquePass[]
  ): boolean;

  /**
   * List this renderer's post-opaque passes in draw order.
   */
  getPostOpaquePasses(sceneRenderer: vtkRenderer): WebGPUPostOpaquePass[];

  /**
   * Register caller-owned passes in draw order. They run before
   * translucency and volumes. Clear the list to unregister them.

   */
  setPostOpaquePasses(
    sceneRenderer: vtkRenderer,
    renderPasses?: WebGPUPostOpaquePass[]
  ): boolean;

  /**
   * Get the opaque pass, or `undefined` before the first traversal.
   */
  getOpaquePass(): vtkWebGPUOpaquePass | undefined;

  /**
   * Set the opaque pass. Do not replace it while a frame is drawn, because its
   * color texture holds the renderers drawn so far.
   *
   * The forward pass calls `setPreserveMultisampledColor` and `setClearColor`
   * of this pass for every renderer, so values that you set have no effect. A
   * pass of your own that does not follow them can show an earlier frame, or
   * blend the renderers below twice. With more than one sample, it can also
   * lose the opaque image.
   */
  setOpaquePass(opaquePass: WebGPUOpaquePass): boolean;

  /**
   * Get the translucent pass, or `null` while no renderer has held any
   * translucent actor. It has the type of the default pass, so cast a pass that
   * you set and that is not an order independent one.
   */
  getTranslucentPass(): Nullable<vtkWebGPUOrderIndependentTranslucentPass>;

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
  setVolumePass(volumePass: WebGPUVolumePass): boolean;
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
