import { vtkObject } from '../../../interfaces';
import { Vector4 } from '../../../types';
import { vtkRenderPass } from '../../SceneGraph/RenderPass';
import { IViewNodeInitialValues, vtkViewNode } from '../../SceneGraph/ViewNode';
import { vtkWebGPURenderer } from '../Renderer';

/**
 * The cached matrices recomputed whenever the renderable, the buffer shift or
 * the stabilized center of the renderer changes. `bcwc` maps buffer
 * coordinates to world coordinates and `bcsc` maps them to stabilized
 * coordinates.
 */
export interface IWebGPUActorKeyMatrices {
  normalMatrix: Float64Array;
  bcwc: Float64Array;
  bcsc: Float64Array;
}

export interface IWebGPUActorInitialValues extends IViewNodeInitialValues {
  propID?: number;
}

export interface vtkWebGPUActor extends vtkViewNode {
  /**
   * Builds myself: resolve the renderer and render window, claim a prop id and
   * adopt the renderable's mapper as a child.
   * @param prepass
   */
  buildPass(prepass: boolean): void;

  /**
   * Render both opaque and translucent actors.
   * @param {vtkRenderPass} renderPass
   */
  traverseZBufferPass(renderPass: vtkRenderPass): void;

  /**
   * Render only opaque actors.
   * @param {vtkRenderPass} renderPass
   */
  traverseOpaqueZBufferPass(renderPass: vtkRenderPass): void;

  /**
   * @param {vtkRenderPass} renderPass
   */
  traverseOpaquePass(renderPass: vtkRenderPass): void;

  /**
   * @param {vtkRenderPass} renderPass
   */
  traverseTranslucentPass(renderPass: vtkRenderPass): void;

  /**
   * @param prepass
   * @param {vtkRenderPass} renderPass
   */
  queryPass(prepass: boolean, renderPass: vtkRenderPass): void;

  /**
   * The model-space translation added to the points in this actor's vertex
   * buffers. In a shader, `vertexBC.xyz - mapperUBO.BufferShift` is thus the
   * model coordinate.
   *
   * It is zero unless the points are so far from the origin that the view
   * needs them relative to a nearer center. Camera and actor moves update the
   * key matrices without repacking vertices. A mesh that is thousands of times
   * larger than what the camera sees is the exception: its translation follows
   * the view, for exact positions.
   *
   * When an application packs or draws the mesh with code of its own, it is
   * the translation of the actor minus the stabilized center of the renderer.
   * For a mesh in display coordinates it is the translation of the actor.
   * @param {vtkWebGPURenderer} wgpuRen
   */
  getBufferShift(wgpuRen: vtkWebGPURenderer): Vector4;

  /**
   * Recompute the buffer to world/stabilized and normal matrices if the
   * renderable, the buffer shift or the stabilized center changed.
   * @param {vtkWebGPURenderer} wgpuRen
   */
  getKeyMatrices(wgpuRen: vtkWebGPURenderer): IWebGPUActorKeyMatrices;

  /**
   * The identifier used by hardware selection to recognize this prop.
   */
  getPropID(): number;

  /**
   * The time stamp guarding the cached key matrices.
   */
  getKeyMatricesTime(): vtkObject;
}

/**
 * Method used to decorate a given object (publicAPI+model) with vtkWebGPUActor characteristics.
 *
 * @param publicAPI object on which methods will be bounds (public)
 * @param model object on which data structure will be bounds (protected)
 * @param {IWebGPUActorInitialValues} [initialValues] (default: {})
 */
export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IWebGPUActorInitialValues
): void;

/**
 * Method used to create a new instance of vtkWebGPUActor.
 * @param {IWebGPUActorInitialValues} [initialValues] for pre-setting some of its content
 */
export function newInstance(
  initialValues?: IWebGPUActorInitialValues
): vtkWebGPUActor;

/**
 * The WebGPU backend view node for a vtkActor.
 */
export declare const vtkWebGPUActor: {
  newInstance: typeof newInstance;
  extend: typeof extend;
};
export default vtkWebGPUActor;
