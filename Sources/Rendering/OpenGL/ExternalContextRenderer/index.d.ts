import vtkRenderPass from '../../SceneGraph/RenderPass';
import { IOpenGLRendererInitialValues, vtkOpenGLRenderer } from '../Renderer';

export type IExternalContextRendererInitialValues =
  IOpenGLRendererInitialValues;

export interface vtkExternalContextRenderer extends vtkOpenGLRenderer {
  /**
   * @param prepass
   * @param renderPass
   */
  queryPass(prepass: boolean, renderPass: vtkRenderPass): void;

  /**
   * @param prepass
   */
  translucentPass(prepass: boolean): void;
}

export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IExternalContextRendererInitialValues
): void;

export function newInstance(
  initialValues?: IExternalContextRendererInitialValues
): vtkExternalContextRenderer;

export declare const vtkExternalContextRenderer: {
  newInstance: typeof newInstance;
  extend: typeof extend;
};
export default vtkExternalContextRenderer;
