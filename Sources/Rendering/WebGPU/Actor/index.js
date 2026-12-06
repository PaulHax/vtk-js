import { mat4 } from 'gl-matrix';

import macro from 'vtk.js/Sources/macros';
import vtkProp from 'vtk.js/Sources/Rendering/Core/Prop';
import vtkViewNode from 'vtk.js/Sources/Rendering/SceneGraph/ViewNode';

import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';
import { getWebGPUContext } from 'vtk.js/Sources/Rendering/WebGPU/Helpers/Context';
import {
  countSlowPath,
  isVerifyingChanges,
  newChangeCounter,
  newChangeWatcher,
  throwMissedChange,
} from 'vtk.js/Sources/Rendering/WebGPU/Helpers/ChangeWatcher';

const { CoordinateSystem } = vtkProp;

const QueryState = { UNKNOWN: 0, HIDDEN: 1, OPAQUE: 2, TRANSLUCENT: 3 };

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
      watchActor();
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
    } else {
      if (model.renderable.getNestedVisibility()) {
        updateShiftIfChanged();
      }
      model.retainedVersion = isSubtreeWatched()
        ? model.subtreeChanges.version
        : null;
      model.retainedVisibility = model.renderable.getNestedVisibility();
    }
  };

  // After the mapper node built, so the input is up to date.
  function updateShiftIfChanged() {
    const version = model.children[0]?.getChangeVersion?.() ?? null;
    if (version === null || version !== model.shiftVersion) {
      if (updateBufferShift()) {
        countSlowPath();
      }
      model.shiftVersion = version;
    } else if (isVerifyingChanges() && updateBufferShift()) {
      throwMissedChange('The mapper or the input of an actor');
    }
  }

  // Whether this actor, its mapper node and its cell array mappers all
  // count their changes on the counter of this actor.
  function isSubtreeWatched() {
    const mapperNode = model.children[0];
    if (
      publicAPI.getChangeVersion() === null ||
      (mapperNode?.getChangeVersion?.() ?? null) === null
    ) {
      return false;
    }
    const cellMappers = mapperNode.getChildren();
    for (let i = 0; i < cellMappers.length; i++) {
      if (!cellMappers[i].isPreparedFor) {
        return false;
      }
    }
    return true;
  }

  // Every watcher of this actor and its mapper nodes counts its changes
  // here as well.
  publicAPI.getSubtreeChanges = () => model.subtreeChanges;

  // Nothing that the build of this actor and its mapper nodes reads changed
  // since they were last traversed. The nested visibility depends on parent
  // props, which are not watched. Reading the input can run an upstream
  // pipeline that edits its output in place, so the change count is compared
  // after it.
  function isUnchanged() {
    const actor = model.renderable;
    const mapperNode = model.children[0];
    return (
      model.retainedVersion !== null &&
      model.children.length === 1 &&
      mapperNode.getRenderable() === actor.getMapper() &&
      mapperNode.isInputUnchanged() &&
      model.subtreeChanges.version === model.retainedVersion &&
      actor.getProperty() === model.watchedProperty &&
      (actor.getBackfaceProperty?.() ?? null) ===
        model.watchedBackfaceProperty &&
      actor.getNestedVisibility() === model.retainedVisibility
    );
  }

  // Whether this actor can do its part of a pass from what it kept: nothing
  // to build, the opaque or translucent count of the query pass, and the
  // prepared draws of its cell array mappers.
  publicAPI.isRetained = (renderPass, operation) => {
    if (operation === 'buildPass') {
      model.retained = isUnchanged();
      if (!model.retained) {
        model.queryState = QueryState.UNKNOWN;
      }
      return model.retained;
    }
    if (!model.retained) {
      return false;
    }
    if (operation === 'queryPass') {
      return model.queryState !== QueryState.UNKNOWN;
    }
    if (operation === 'opaquePass') {
      return (
        !isDrawnOpaque() ||
        model.children[0].isPreparedFor(model.WebGPURenderer.getRenderEncoder())
      );
    }
    return true;
  };

  function isDrawnOpaque() {
    return model.retainedVisibility && model.queryState === QueryState.OPAQUE;
  }

  publicAPI.traverseRetained = (renderPass, operation) => {
    if (!publicAPI.isRetained(renderPass, operation)) {
      return false;
    }
    if (operation === 'queryPass') {
      if (model.queryState === QueryState.OPAQUE) {
        renderPass.incrementOpaqueActorCount();
      } else if (model.queryState === QueryState.TRANSLUCENT) {
        renderPass.incrementTranslucentActorCount();
      }
    } else if (operation === 'opaquePass' && isDrawnOpaque()) {
      model.children[0].registerPrepared(
        model.WebGPURenderer.getRenderEncoder()
      );
    }
    return true;
  };

  // Setting a property does not modify the actor, so the property objects
  // are compared on every build.
  function watchActor() {
    const actor = model.renderable;
    const property = actor.getProperty();
    const backfaceProperty = actor.getBackfaceProperty?.() ?? null;
    if (
      !model.watching ||
      property !== model.watchedProperty ||
      backfaceProperty !== model.watchedBackfaceProperty
    ) {
      model.watcher.watch([actor, property, backfaceProperty]);
      model.watchedProperty = property;
      model.watchedBackfaceProperty = backfaceProperty;
      model.watching = true;
      model.watcher.signal();
    }
  }

  // Changes whenever the actor, its property or its backface property is
  // modified or replaced. Null for subclasses, whose matrices can depend on
  // more, such as the camera of a follower.
  publicAPI.getChangeVersion = () =>
    model.renderable.getClassName() === 'vtkActor'
      ? model.watcher.getVersion()
      : null;

  function releaseWatcher() {
    model.watcher.release();
    model.watching = false;
    model.watchedProperty = null;
    model.watchedBackfaceProperty = null;
  }

  publicAPI.releaseGraphicsResources = () => {
    releaseWatcher();
  };

  const superDelete = publicAPI.delete;
  publicAPI.delete = () => {
    releaseWatcher();
    superDelete();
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
      let queryState = QueryState.HIDDEN;
      if (model.renderable?.getVisibility()) {
        queryState = model.renderable.getIsOpaque()
          ? QueryState.OPAQUE
          : QueryState.TRANSLUCENT;
      }
      if (
        isVerifyingChanges() &&
        model.retained &&
        model.queryState !== QueryState.UNKNOWN &&
        model.queryState !== queryState
      ) {
        throwMissedChange('The visibility or opacity of an actor');
      }
      model.queryState = queryState;
      if (queryState === QueryState.OPAQUE) {
        renderPass.incrementOpaqueActorCount();
      } else if (queryState === QueryState.TRANSLUCENT) {
        renderPass.incrementTranslucentActorCount();
      }
    }
  };

  // The shift changes only in the build pass, never in getKeyMatrices.
  publicAPI.getBufferShift = () => model.bufferShift;

  // Buffers store model coordinates relative to the center of the mapper's
  // bounds, updated once per frame. The shift depends only on the geometry,
  // so moving the camera or the actor never repacks vertices; the matrices
  // carry those changes.
  function updateBufferShift() {
    // The center comes from the bounds, which change only with the mapper or
    // its input.
    const mapper = model.renderable.getMapper();
    const input = mapper?.getInputData?.();
    const boundsInputs = model.boundsInputs;
    const mapperTime = mapper?.getMTime();
    const mapperNode = model.children[0];
    const inputTime = mapperNode?.getDataSetMTime
      ? mapperNode.getDataSetMTime(input)
      : input?.getMTime?.();
    if (
      boundsInputs[0] === mapper &&
      boundsInputs[1] === mapperTime &&
      boundsInputs[2] === input &&
      boundsInputs[3] === inputTime
    ) {
      return false;
    }
    boundsInputs[0] = mapper;
    boundsInputs[1] = mapperTime;
    boundsInputs[2] = input;
    boundsInputs[3] = inputTime;
    const center = mapper?.getCenter?.() ?? [0, 0, 0];
    for (let axis = 0; axis < 3; axis++) {
      if (model.bufferShift[axis] !== -center[axis]) {
        model.bufferShift[axis] = -center[axis];
        shiftChanged = true;
      }
    }
    return true;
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
  // mapper, mapper mtime, input, input mtime of the current buffer shift
  model.boundsInputs = [];
  // the parent node the WebGPU renderer and render window were found from
  model.contextParent = null;
  // the actor, its property and its backface property
  model.watcher = newChangeWatcher();
  model.watching = false;
  model.watchedProperty = null;
  model.watchedBackfaceProperty = null;
  model.subtreeChanges = newChangeCounter();
  model.watcher.setCounter(model.subtreeChanges);
  // the change version of the mapper node at the last buffer shift update
  model.shiftVersion = null;
  // the subtree version and nested visibility after the last traversal,
  // whether this frame does without traversing, and the last query result
  model.retainedVersion = null;
  model.retainedVisibility = false;
  model.retained = false;
  model.queryState = QueryState.UNKNOWN;

  // Object methods
  vtkWebGPUActor(publicAPI, model);
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(extend);

// ----------------------------------------------------------------------------

export default { newInstance, extend };

// Register ourself to WebGPU backend if imported
registerOverride('vtkActor', newInstance);
