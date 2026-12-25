import { IOpenGLRendererInitialValues, vtkOpenGLRenderer } from '../Renderer';

export type IExternalContextRendererInitialValues =
  IOpenGLRendererInitialValues;

export type vtkExternalContextRenderer = vtkOpenGLRenderer;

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
