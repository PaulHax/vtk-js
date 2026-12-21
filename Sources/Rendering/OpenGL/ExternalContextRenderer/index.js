import macro from 'vtk.js/Sources/macros';
import { extend as extendOpenGLRenderer } from 'vtk.js/Sources/Rendering/OpenGL/Renderer';

function vtkExternalContextRenderer(publicAPI, model) {
  model.classHierarchy.push('vtkExternalContextRenderer');

  const superSetSelector = publicAPI.setSelector;
  const superClear = publicAPI.clear;
  const superZBufferPass = publicAPI.zBufferPass;

  // Called before a selector draws and after it has read the result
  publicAPI.setSelector = (selector) => {
    model.selectorChanged?.(selector);
    return superSetSelector(selector);
  };

  publicAPI.clear = () => {
    if (model._openGLRenderWindow.getAutoClear()) {
      superClear();
      return;
    }

    // Leave the host framebuffer contents alone, but still establish the
    // scissor/viewport/depth-test state the parent clear() sets up.
    const gl = model.context;
    const ts = publicAPI.getTiledSizeAndOrigin();
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(ts.lowerLeftU, ts.lowerLeftV, ts.usize, ts.vsize);
    gl.viewport(ts.lowerLeftU, ts.lowerLeftV, ts.usize, ts.vsize);
    gl.enable(gl.DEPTH_TEST);
  };

  // The translucent pass empties its framebuffer itself
  publicAPI.opaqueZBufferPass = superZBufferPass;
  publicAPI.zBufferPass = (prepass) => {
    if (prepass) {
      model.beforeDepthCapture?.(model.renderable);
    }
    superZBufferPass(prepass);
  };
}

export function extend(publicAPI, model, initialValues = {}) {
  extendOpenGLRenderer(publicAPI, model, initialValues);
  vtkExternalContextRenderer(publicAPI, model);
}

export const newInstance = macro.newInstance(
  extend,
  'vtkExternalContextRenderer'
);

export default { newInstance, extend };
