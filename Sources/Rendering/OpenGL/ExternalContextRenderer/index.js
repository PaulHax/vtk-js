import macro from 'vtk.js/Sources/macros';
import { extend as extendOpenGLRenderer } from 'vtk.js/Sources/Rendering/OpenGL/Renderer';

function vtkExternalContextRenderer(publicAPI, model) {
  model.classHierarchy.push('vtkExternalContextRenderer');

  const superSetSelector = publicAPI.setSelector;
  const superClear = publicAPI.clear;
  const superZBufferPass = publicAPI.zBufferPass;
  // The last picture whose passes need the depth of the host
  let hostDepthPicture = null;
  const usesHostDepth = () => hostDepthPicture === model.getPicture();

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

  // Translucent actors and volumes do not draw against the depth buffer of the
  // host: they get a copy of the depth that this renderer starts from. A
  // selection does not, and inside a frame it leaves the copy to the frame.
  publicAPI.queryPass = (prepass, renderPass) => {
    if (prepass || model.isSelecting()) {
      return;
    }
    const renderWindow = model._openGLRenderWindow;
    const hasVolumes = renderPass.getVolumeCount() > 0;
    const keepsDepth =
      !renderWindow.getAutoClear() || model.renderable.getPreserveDepthBuffer();
    const hasCopy =
      keepsDepth &&
      (hasVolumes || renderPass.getTranslucentActorCount() > 0) &&
      // Some passes draw into a framebuffer of vtk.js
      !renderWindow.getActiveFramebuffer() &&
      model.hostDepth.copy(publicAPI.getTiledSizeAndOrigin());
    hostDepthPicture = hasCopy ? model.getPicture() : null;
    if (hasCopy && hasVolumes) {
      renderPass.requestDepth();
    }
  };

  // The translucent pass empties its framebuffer itself
  publicAPI.opaqueZBufferPass = superZBufferPass;
  publicAPI.zBufferPass = (prepass) => {
    if (prepass) {
      model.beforeDepthCapture?.(model.renderable);
    }
    superZBufferPass(prepass);
    // Also for a selection inside a frame, whose volumes read this depth next
    if (prepass && usesHostDepth()) {
      model.hostDepth.draw(publicAPI.getTiledSizeAndOrigin(), true);
    }
  };

  // Without a framebuffer of its own, the pass draws against the depth itself
  publicAPI.translucentPass = (prepass) => {
    if (
      prepass &&
      usesHostDepth() &&
      !model.isSelecting() &&
      model._openGLRenderWindow.getActiveFramebuffer()
    ) {
      model.hostDepth.draw(publicAPI.getTiledSizeAndOrigin(), false);
    }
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
