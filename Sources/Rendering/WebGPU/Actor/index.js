import { mat4 } from 'gl-matrix';

import macro from 'vtk.js/Sources/macros';
import vtkBoundingBox from 'vtk.js/Sources/Common/DataModel/BoundingBox';
import { getSkinningData } from 'vtk.js/Sources/Common/Core/AnimationMixer';
import vtkProp from 'vtk.js/Sources/Rendering/Core/Prop';
import vtkViewNode from 'vtk.js/Sources/Rendering/SceneGraph/ViewNode';

import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';
import { getWebGPUContext } from 'vtk.js/Sources/Rendering/WebGPU/Helpers/Context';

const { CoordinateSystem } = vtkProp;

// ----------------------------------------------------------------------------
// vtkWebGPUActor methods
// ----------------------------------------------------------------------------

function vtkWebGPUActor(publicAPI, model) {
  // Set our className
  model.classHierarchy.push('vtkWebGPUActor');

  let shiftChanged = false;

  // Builds myself.
  publicAPI.buildPass = (prepass) => {
    if (prepass) {
      // View nodes keep their parent for life.
      if (model.contextParent !== model._parent) {
        const { renderer, renderWindow } = getWebGPUContext(publicAPI);
        model.WebGPURenderer = renderer;
        model.WebGPURenderWindow = renderWindow;
        model.contextParent = model._parent;
      }
      if (model.propID === undefined) {
        model.propID = model.WebGPURenderWindow.getUniquePropID();
      }
      // The only child is the node of the mapper.
      const mapper = model.renderable.getMapper();
      if (
        model.children.length !== 1 ||
        model.children[0].getRenderable() !== mapper
      ) {
        publicAPI.prepareNodes();
        publicAPI.addMissingNode(mapper);
        publicAPI.removeUnusedNodes();
      }
    } else if (model.renderable.getNestedVisibility()) {
      // After the mapper node built, so its input is up to date.
      updateBufferShift();
    }
  };

  // A hidden actor draws nothing, so its mapper nodes skip the passes that
  // prepare drawing. They build again in the first frame the actor is shown.
  function traverseMapperIfVisible(renderPass) {
    publicAPI.apply(renderPass, true);
    if (model.children[0] && model.renderable.getNestedVisibility()) {
      model.children[0].traverse(renderPass);
    }
    publicAPI.apply(renderPass, false);
  }

  publicAPI.traverseBuildPass = traverseMapperIfVisible;
  publicAPI.traverseCameraPass = traverseMapperIfVisible;

  // Only the actor itself answers the query pass.
  publicAPI.traverseQueryPass = (renderPass) => {
    publicAPI.apply(renderPass, true);
    publicAPI.apply(renderPass, false);
  };

  // render both opaque and translucent actors
  publicAPI.traverseZBufferPass = (renderPass) => {
    if (
      !model.renderable ||
      !model.renderable.getNestedVisibility() ||
      (model.WebGPURenderer.getSelector() &&
        !model.renderable.getNestedPickable())
    ) {
      return;
    }

    publicAPI.apply(renderPass, true);

    if (model.children[0]) {
      model.children[0].traverse(renderPass);
    }

    publicAPI.apply(renderPass, false);
  };

  // only render opaque actors
  publicAPI.traverseOpaqueZBufferPass = (renderPass) =>
    publicAPI.traverseOpaquePass(renderPass);

  // we draw textures, then mapper, then post pass textures
  publicAPI.traverseOpaquePass = (renderPass) => {
    if (
      !model.renderable ||
      !model.renderable.getNestedVisibility() ||
      !model.renderable.getIsOpaque() ||
      (model.WebGPURenderer.getSelector() &&
        !model.renderable.getNestedPickable())
    ) {
      return;
    }

    publicAPI.apply(renderPass, true);

    if (model.children[0]) {
      model.children[0].traverse(renderPass);
    }

    publicAPI.apply(renderPass, false);
  };

  // we draw textures, then mapper, then post pass textures
  publicAPI.traverseTranslucentPass = (renderPass) => {
    if (
      !model.renderable ||
      !model.renderable.getNestedVisibility() ||
      model.renderable.getIsOpaque() ||
      (model.WebGPURenderer.getSelector() &&
        !model.renderable.getNestedPickable())
    ) {
      return;
    }

    publicAPI.apply(renderPass, true);

    if (model.children[0]) {
      model.children[0].traverse(renderPass);
    }

    publicAPI.apply(renderPass, false);
  };

  publicAPI.queryPass = (prepass, renderPass) => {
    if (prepass) {
      if (!model.renderable || !model.renderable.getVisibility()) {
        return;
      }
      if (model.renderable.getIsOpaque()) {
        renderPass.incrementOpaqueActorCount();
      } else {
        renderPass.incrementTranslucentActorCount();
      }
    }
  };

  // The shift changes only in the build pass, never in getKeyMatrices.
  publicAPI.getBufferShift = () => model.bufferShift;

  // Buffers store model coordinates relative to the center of the points that
  // the mapper node packs, for glyphs those of the source. The shift depends
  // only on these points, so moving the camera, the actor or the glyphs never
  // repacks vertices; the matrices carry those changes.
  function updateBufferShift() {
    // Joint matrices act on model coordinates, so a skinned mesh has no shift.
    const points = getSkinningData(model.renderable)
      ? null
      : model.children[0]?.getCurrentInput?.()?.getPoints();
    // Modified times are unique, so this one also tells the points apart.
    const pointsTime = points?.getMTime() ?? 0;
    if (model.shiftTime === pointsTime) {
      return;
    }
    model.shiftTime = pointsTime;
    const center = points
      ? vtkBoundingBox.getCenter(points.getBounds())
      : [0, 0, 0];
    for (let axis = 0; axis < 3; axis++) {
      // One point at infinity must not take the others along.
      const shift = Number.isFinite(center[axis]) ? -center[axis] : 0;
      if (model.bufferShift[axis] !== shift) {
        model.bufferShift[axis] = shift;
        shiftChanged = true;
      }
    }
  }

  publicAPI.getKeyMatrices = (wgpuRen) => {
    // has the actor, the geometry or the stabilization center changed?
    if (
      shiftChanged ||
      Math.max(model.renderable.getMTime(), wgpuRen.getStabilizedTime()) >
        model.keyMatricesTime.getMTime()
    ) {
      shiftChanged = false;
      model.renderable.computeMatrix();

      const mcwc = model.renderable.getMatrix();

      mat4.transpose(model.keyMatrices.bcwc, mcwc);

      if (model.renderable.getIsIdentity()) {
        mat4.identity(model.keyMatrices.normalMatrix);
      } else {
        // we use bcwc BEFORE the translate below (just to get transposed mcvc)
        mat4.copy(model.keyMatrices.normalMatrix, model.keyMatrices.bcwc);
        // zero out translation
        model.keyMatrices.normalMatrix[3] = 0.0;
        model.keyMatrices.normalMatrix[7] = 0.0;
        model.keyMatrices.normalMatrix[11] = 0.0;
        mat4.invert(
          model.keyMatrices.normalMatrix,
          model.keyMatrices.normalMatrix
        );
        mat4.transpose(
          model.keyMatrices.normalMatrix,
          model.keyMatrices.normalMatrix
        );
      }

      // only need the buffer shift to get to world
      mat4.translate(model.keyMatrices.bcwc, model.keyMatrices.bcwc, [
        -model.bufferShift[0],
        -model.bufferShift[1],
        -model.bufferShift[2],
      ]);

      // Stabilized coordinates subtract the center in world space, after the
      // actor transform. In double precision the remaining translation is
      // small near the camera, so it survives the float32 uniform.
      mat4.copy(model.keyMatrices.bcsc, model.keyMatrices.bcwc);
      if (model.renderable.getCoordinateSystem() === CoordinateSystem.WORLD) {
        const center = wgpuRen.getStabilizedCenterByReference();
        model.keyMatrices.bcsc[12] -= center[0];
        model.keyMatrices.bcsc[13] -= center[1];
        model.keyMatrices.bcsc[14] -= center[2];
      }

      model.keyMatricesTime.modified();
    }

    return model.keyMatrices;
  };
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

const DEFAULT_VALUES = {
  keyMatricesTime: null,
  keyMatrices: null,
  propID: undefined,
  bufferShift: undefined,
};

// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);

  // Inheritance
  vtkViewNode.extend(publicAPI, model, initialValues);

  model.keyMatricesTime = {};
  macro.obj(model.keyMatricesTime, { mtime: 0 });
  model.keyMatrices = {
    normalMatrix: new Float64Array(16),
    bcwc: new Float64Array(16),
    bcsc: new Float64Array(16),
  };

  macro.get(publicAPI, model, ['propID', 'keyMatricesTime']);

  model.bufferShift = [0, 0, 0, 0];
  // the modified time of the points that the buffer shift was made for
  model.shiftTime = 0;
  // the parent node the WebGPU renderer and render window were found from
  model.contextParent = null;

  // Object methods
  vtkWebGPUActor(publicAPI, model);
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(extend);

// ----------------------------------------------------------------------------

export default { newInstance, extend };

// Register ourself to WebGPU backend if imported
registerOverride('vtkActor', newInstance);
