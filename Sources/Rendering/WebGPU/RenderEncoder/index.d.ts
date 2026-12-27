/// <reference types="@webgpu/types" />

import { Nullable } from '../../../types';
import { vtkObject } from '../../../interfaces';
import vtkWebGPUBindGroup from '../BindGroup';
import vtkWebGPUPipeline, { IWebGPUPipelineSettings } from '../Pipeline';
import vtkWebGPUTextureView from '../TextureView';

/**
 * A callback registered by a mapper, invoked with the render encoder once its
 * pipeline is bound.
 */
export type WebGPUDrawCallback = (
  renderEncoder: vtkWebGPURenderEncoder
) => void;

export interface IWebGPURenderEncoderInitialValues {
  description?: GPURenderPassDescriptor;
  handle?: Nullable<GPURenderPassEncoder>;
  boundPipeline?: Nullable<vtkWebGPUPipeline>;
  pipelineHash?: Nullable<string>;
  /**
   * Run the draw callbacks in the order they were registered, not pipeline by
   * pipeline. Default false.
   */
  preserveDrawOrder?: boolean;
  pipelineSettings?: IWebGPUPipelineSettings;
  replaceShaderCodeFunction?: Nullable<(pipeline: vtkWebGPUPipeline) => void>;
  depthTextureView?: Nullable<vtkWebGPUTextureView>;
  label?: Nullable<string>;
}

export interface vtkWebGPURenderEncoder extends vtkObject {
  /**
   * Begin the render pass on a command encoder, clearing the draw callbacks
   * registered for the previous pass. When the render window measures the GPU
   * time of the frame, the pass writes timestamps and is reported under the
   * label of this render encoder.
   * @param {GPUCommandEncoder} encoder
   */
  begin(encoder: GPUCommandEncoder): void;

  /**
   * Invoke the registered draw callbacks, pipeline by pipeline, then end the
   * render pass.
   */
  end(): void;

  /**
   * Bind a pipeline, unless it is already bound, and check that its
   * attachments match the ones of this encoder.
   * @param {vtkWebGPUPipeline} pl
   */
  setPipeline(pl: vtkWebGPUPipeline): void;

  /**
   * Apply this encoder's shader replacements to a pipeline.
   * @param {vtkWebGPUPipeline} pipeline
   */
  replaceShaderCode(pipeline: vtkWebGPUPipeline): void;

  /**
   * Set the texture view of a color attachment.
   * @param {Number} idx
   * @param {vtkWebGPUTextureView} view
   */
  setColorTextureView(idx: number, view: vtkWebGPUTextureView): void;

  /** Set or clear the resolve target of a multisampled color attachment. */
  setResolveTextureView(
    idx: number,
    view: Nullable<vtkWebGPUTextureView>
  ): void;

  /**
   * Bind a bind group at the index the bound pipeline registered its layout
   * under.
   * @param {vtkWebGPUBindGroup} bg
   */
  activateBindGroup(bg: vtkWebGPUBindGroup): void;

  /**
   * Point the color and depth attachments of the pass description at the
   * handles of the currently set texture views.
   */
  attachTextureViews(): void;

  /**
   * Register a draw callback to run for a pipeline when the pass ends. This
   * pass leaves it out when the pipeline has no handle, because its background
   * compilation is not finished or failed.
   * @param {vtkWebGPUPipeline} pipeline
   * @param {WebGPUDrawCallback} cb
   * @param {Boolean} [afterOpaque] run it after all callbacks registered
   * without this (default: false)
   */
  registerDrawCallback(
    pipeline: vtkWebGPUPipeline,
    cb: WebGPUDrawCallback,
    afterOpaque?: boolean
  ): void;

  /**
   * Set a bind group on the render pass. This and the two methods for buffers
   * skip what is set already, until application code gets the pass handle.
   */
  setBindGroup(
    index: GPUIndex32,
    bindGroup: Nullable<GPUBindGroup>,
    dynamicOffsets?: Iterable<GPUBufferDynamicOffset>
  ): void;

  /**
   * Set the index buffer of the render pass.
   */
  setIndexBuffer(
    buffer: GPUBuffer,
    indexFormat: GPUIndexFormat,
    offset?: GPUSize64,
    size?: GPUSize64
  ): void;

  /**
   * Set a vertex buffer of the render pass.
   */
  setVertexBuffer(
    slot: GPUIndex32,
    buffer: Nullable<GPUBuffer>,
    offset?: GPUSize64,
    size?: GPUSize64
  ): void;

  /**
   * Forwarded to the underlying render pass encoder.
   */
  draw(
    vertexCount: GPUSize32,
    instanceCount?: GPUSize32,
    firstVertex?: GPUSize32,
    firstInstance?: GPUSize32
  ): void;

  /**
   * Forwarded to the underlying render pass encoder.
   */
  drawIndexed(
    indexCount: GPUSize32,
    instanceCount?: GPUSize32,
    firstIndex?: GPUSize32,
    baseVertex?: GPUSignedOffset32,
    firstInstance?: GPUSize32
  ): void;

  /**
   * Forwarded to the underlying render pass encoder.
   */
  setScissorRect(x: number, y: number, width: number, height: number): void;

  /**
   * Forwarded to the underlying render pass encoder.
   */
  setViewport(
    x: number,
    y: number,
    width: number,
    height: number,
    minDepth: number,
    maxDepth: number
  ): void;

  /**
   * Get the pipeline currently bound on this encoder.
   */
  getBoundPipeline(): Nullable<vtkWebGPUPipeline>;

  /**
   * Get the texture views of the color attachments.
   */
  getColorTextureViews(): vtkWebGPUTextureView[];

  /**
   * Get the texture view of the depth attachment.
   */
  getDepthTextureView(): Nullable<vtkWebGPUTextureView>;

  /**
   * Set the texture view of the depth attachment.
   * @param {vtkWebGPUTextureView} depthTextureView
   */
  setDepthTextureView(
    depthTextureView: Nullable<vtkWebGPUTextureView>
  ): boolean;

  /**
   * Get the render pass description this encoder begins its pass with.
   */
  getDescription(): GPURenderPassDescriptor;

  /**
   * Set the render pass description this encoder begins its pass with.
   * @param {GPURenderPassDescriptor} description
   */
  setDescription(description: GPURenderPassDescriptor): boolean;

  /**
   * Get the underlying render pass encoder, valid between begin() and end().
   * Its owner can set bind groups and buffers on it, so from then on this
   * encoder sets its own for every draw of the pass.
   */
  getHandle(): Nullable<GPURenderPassEncoder>;

  /**
   * Set the underlying render pass encoder.
   * @param {GPURenderPassEncoder} handle
   */
  setHandle(handle: Nullable<GPURenderPassEncoder>): boolean;

  /**
   * Get the debug label pushed around the render pass.
   */
  getLabel(): Nullable<string>;

  /**
   * Set the debug label pushed around the render pass.
   * @param {String} label
   */
  setLabel(label: Nullable<string>): boolean;

  /**
   * Get the string mappers add to their pipeline hash for this encoder.
   */
  getPipelineHash(): Nullable<string>;

  /**
   * Set the string mappers add to their pipeline hash for this encoder.
   * @param {String} pipelineHash
   */
  setPipelineHash(pipelineHash: Nullable<string>): boolean;

  /**
   * Get the pipeline settings every pipeline drawing into this encoder starts
   * from.
   */
  getPipelineSettings(): IWebGPUPipelineSettings;

  /**
   * Set the pipeline settings every pipeline drawing into this encoder starts
   * from.
   * @param {IWebGPUPipelineSettings} pipelineSettings
   */
  setPipelineSettings(pipelineSettings: IWebGPUPipelineSettings): boolean;

  /**
   * Get the function performing this encoder's shader replacements.
   */
  getReplaceShaderCodeFunction(): Nullable<
    (pipeline: vtkWebGPUPipeline) => void
  >;

  /**
   * Set the function performing this encoder's shader replacements. The
   * default one writes the computed color out to the first color attachment.
   * @param replaceShaderCodeFunction
   */
  setReplaceShaderCodeFunction(
    replaceShaderCodeFunction: Nullable<(pipeline: vtkWebGPUPipeline) => void>
  ): boolean;
}

/**
 * Method used to decorate a given object (publicAPI+model) with vtkWebGPURenderEncoder characteristics.
 *
 * @param publicAPI object on which methods will be bounds (public)
 * @param model object on which data structure will be bounds (protected)
 * @param {IWebGPURenderEncoderInitialValues} [initialValues] (default: {})
 */
export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IWebGPURenderEncoderInitialValues
): void;

/**
 * Method used to create a new instance of vtkWebGPURenderEncoder.
 * @param {IWebGPURenderEncoderInitialValues} [initialValues] for pre-setting some of its content
 */
export function newInstance(
  initialValues?: IWebGPURenderEncoderInitialValues
): vtkWebGPURenderEncoder;

/**
 * One render pass: the attachments it draws into, the pipeline settings its
 * pipelines are built from, and the draw callbacks the mappers register.
 */
export declare const vtkWebGPURenderEncoder: {
  newInstance: typeof newInstance;
  extend: typeof extend;
};
export default vtkWebGPURenderEncoder;
