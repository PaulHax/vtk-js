import { mat4, vec3 } from 'gl-matrix';

import macro from 'vtk.js/Sources/macros';
import * as vtkMath from 'vtk.js/Sources/Common/Core/Math';
import vtkBoundingBox from 'vtk.js/Sources/Common/DataModel/BoundingBox';
import { getSkinningData } from 'vtk.js/Sources/Common/Core/AnimationMixer';
import vtkProp from 'vtk.js/Sources/Rendering/Core/Prop';
import vtkViewNode from 'vtk.js/Sources/Rendering/SceneGraph/ViewNode';

import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';
import { getWebGPUContext } from 'vtk.js/Sources/Rendering/WebGPU/Helpers/Context';

const { CoordinateSystem } = vtkProp;

const tmpVec3 = new Float64Array(3);
const ORIGIN = [0, 0, 0];

// How far from the view, in world units, the center of the buffers may be. A
// center near the view is not better than one within the depth of the clipping
// range. And within 2048 half heights of the near plane, rounding to float32
// moves a vertex by at most a tenth of a pixel in a view 1000 pixels high.
let reach = 0;
// Modified times are unique, so this one tells which camera the reach is for.
// The actors of a renderer ask one after the other.
let reachTime = 0;
function getReach(camera) {
  const cameraTime = camera.getMTime();
  if (reachTime !== cameraTime) {
    reachTime = cameraTime;
    const [near, far] = camera.getClippingRangeByReference();
    const halfHeight = camera.getParallelProjection()
      ? camera.getParallelScale()
      : near * Math.tan(vtkMath.radiansFromDegrees(camera.getViewAngle()) / 2);
    reach = Math.max(far - near, 2048 * halfHeight);
  }
  return reach;
}

// A scale of zero gives an axis without a length, and a matrix without an
// inverse. No position along that axis matters, so any axis perpendicular to
// the others can stand in for it.
function replaceFlatAxis(matrix) {
  const axes = [0, 4, 8].map((i) => matrix.slice(i, i + 3));
  const flat = axes.findIndex((axis) => vec3.length(axis) === 0);
  if (flat >= 0) {
    const normal = vec3.cross([], axes[(flat + 1) % 3], axes[(flat + 2) % 3]);
    matrix.splice(4 * flat, 3, ...normal);
  }
  return matrix;
}

// ----------------------------------------------------------------------------
// vtkWebGPUActor methods
// ----------------------------------------------------------------------------

function vtkWebGPUActor(publicAPI, model) {
  // Set our className
  model.classHierarchy.push('vtkWebGPUActor');

  let shiftChanged = false;
  // Whether the nodes below the actor are being built.
  let isBuilding = false;
  // Whether a node of an application takes the shift while it is built. The
  // points of the frame are not known at that time.
  let isShiftTakenEarly = false;
  // The translation of the actor relative to the stabilized center
  let translation = ORIGIN;
  // Whether the buffers are relative to a center that this node chooses
  let hasCenter = false;
  // The point of the bounds that is nearest to the stabilized center, once it
  // is needed, and how far it is from the center of the buffers in world units.
  let nearest = null;
  let distance = 0;
  // The modified time of the actor and the stabilized center for the distance.
  let distanceTime = 0;

  // The actor is asked once after each build pass, because with scalar colors
  // the answer takes the scalars and the lookup table of its mapper.
  function isOpaque() {
    model.opaque ??= model.renderable.getIsOpaque();
    return model.opaque;
  }

  // An application can replace the build pass or the matrices.
  const isBuiltHere = () => publicAPI.buildPass === buildPass;
  const hasOwnMatrices = () => publicAPI.getKeyMatrices !== getKeyMatrices;

  // Builds myself.
  function buildPass(prepass) {
    if (prepass) {
      model.opaque = null;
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
      isBuilding = true;
    } else {
      isBuilding = false;
      if (model.renderable.getNestedVisibility() && !hasOwnMatrices()) {
        // After the mapper node built, so its input is up to date.
        updateBufferShift();
      }
    }
  }
  publicAPI.buildPass = buildPass;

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
      !isOpaque() ||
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
      isOpaque() ||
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
      if (isOpaque()) {
        renderPass.incrementOpaqueActorCount();
      } else {
        renderPass.incrementTranslucentActorCount();
      }
    }
  };

  // The shift changes only in the build pass. A call brings it up to date for a
  // node that asks while it is built, and when the pass or the matrices are
  // those of an application.
  function refreshBufferShift() {
    isShiftTakenEarly ||= isBuilding;
    if (isBuilding || !isBuiltHere() || hasOwnMatrices()) {
      updateBufferShift();
    }
  }

  publicAPI.getBufferShift = (wgpuRen) => {
    if (hasOwnMatrices()) {
      // They can set another shift.
      publicAPI.getKeyMatrices(wgpuRen);
    } else {
      refreshBufferShift();
    }
    return model.bufferShift;
  };

  function setShift(shift) {
    for (let axis = 0; axis < 3; axis++) {
      if (model.bufferShift[axis] !== shift[axis]) {
        model.bufferShift[axis] = shift[axis];
        shiftChanged = true;
      }
    }
  }

  function setCenter(center) {
    // One point at infinity must not take the others along.
    setShift(center.map((value) => (Number.isFinite(value) ? -value : 0)));
  }

  // The view does not move display coordinates.
  function isInWorld() {
    return model.renderable.getCoordinateSystem() === CoordinateSystem.WORLD;
  }

  function getTranslation() {
    const matrix = model.renderable.getMatrix();
    const center = isInWorld()
      ? model.WebGPURenderer.getStabilizedCenterByReference()
      : ORIGIN;
    return [0, 1, 2].map((axis) => matrix[4 * axis + 3] - center[axis]);
  }

  // Whether nodes of the toolkit pack and draw all points. They follow any
  // shift.
  function isDrawnByToolkit(mapper, points) {
    if (!points || isShiftTakenEarly || hasOwnMatrices()) {
      return false;
    }
    const children = mapper.getChildrenByReference();
    return (children.length ? children : [mapper]).every(
      (node) => node.isCustomized?.() === false
    );
  }

  // An upper bound of the distances of the points from the center of the
  // buffers, in world units: no distance grows by more than the norm of the
  // matrix.
  function getMaxDistance(bounds) {
    if (!vtkBoundingBox.isValid(bounds)) {
      return 0;
    }
    const corner = model.bufferShift
      .slice(0, 3)
      .map((shift, axis) =>
        Math.max(
          Math.abs(bounds[2 * axis] + shift),
          Math.abs(bounds[2 * axis + 1] + shift)
        )
      );
    const scales = mat4.getScaling(tmpVec3, model.renderable.getMatrix());
    return vec3.length(corner) * vec3.length(scales);
  }

  // The distance of a point from the center of the buffers, in world units
  function getDistance(point) {
    const mcwc = mat4.transpose([], model.renderable.getMatrix());
    const [x, y, z] = model.bufferShift;
    return vec3.distance(
      vec3.transformMat4([], point, mcwc),
      vec3.transformMat4([], [-x, -y, -z], mcwc)
    );
  }

  function findNearest(bounds) {
    const mcwc = mat4.transpose([], model.renderable.getMatrix());
    const wcmc =
      mat4.invert([], mcwc) ?? mat4.invert([], replaceFlatAxis(mcwc));
    return (
      wcmc &&
      vtkMath.clampVector(
        vec3.transformMat4(
          [],
          model.WebGPURenderer.getStabilizedCenterByReference(),
          wcmc
        ),
        vtkBoundingBox.getMinPoint(bounds),
        vtkBoundingBox.getMaxPoint(bounds)
      )
    );
  }

  // Buffers store the points that the mapper node packs, for glyphs those of
  // the source, in model coordinates relative to a center. The matrices carry
  // the moves of the camera, the actor and the glyphs, so these do not repack
  // vertices.
  //
  // The center is the origin as long as float32 is exact enough near the view,
  // then the center of the points, and for a close view of a mesh that is much
  // larger than the view the point nearest to it.
  //
  // Vertex buffers and shaders of an application can count on the translation
  // of the actor relative to the stabilized center as the shift.
  function updateBufferShift() {
    const actor = model.renderable;
    const renderer = model.WebGPURenderer;
    const mapper = model.children[0];
    // Joint matrices act on model coordinates, so a skinned mesh has no shift.
    const isSkinned = !!getSkinningData(actor);
    const points = isSkinned
      ? null
      : mapper?.getCurrentInput?.()?.getPoints?.();
    // Modified times are unique, so this one also tells the points apart.
    const pointsTime = points?.getMTime?.() ?? 0;
    const hasNewPoints = model.shiftTime !== pointsTime;
    model.shiftTime = pointsTime;
    const time = Math.max(actor.getMTime(), renderer.getStabilizedTime());
    const isMoved = distanceTime !== time;
    distanceTime = time;
    if (hasNewPoints || isMoved) {
      translation = isSkinned ? ORIGIN : getTranslation();
    }

    const hadCenter = hasCenter;
    hasCenter =
      translation.some((value) => value !== 0) &&
      isInWorld() &&
      isDrawnByToolkit(mapper, points);
    if (!hasCenter) {
      setShift(translation);
      return;
    }
    if (!hadCenter) {
      setShift(ORIGIN);
    }
    if (hasNewPoints || isMoved || !hadCenter) {
      nearest = null;
      distance = getMaxDistance(points.getBounds());
    }
    const maxDistance = getReach(renderer.getRenderable().getActiveCamera());
    if (distance > maxDistance && !nearest) {
      nearest = findNearest(points.getBounds());
      distance = nearest ? getDistance(nearest) : 0;
    }
    if (distance > maxDistance) {
      setCenter(vtkBoundingBox.getCenter(points.getBounds()));
      distance = getDistance(nearest);
      if (distance > maxDistance) {
        setCenter(nearest);
        distance = 0;
      }
    }
  }

  function getKeyMatrices(wgpuRen) {
    refreshBufferShift();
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
  }
  publicAPI.getKeyMatrices = getKeyMatrices;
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
  // whether the actor is opaque, null from the build pass until a pass asks
  model.opaque = null;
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
