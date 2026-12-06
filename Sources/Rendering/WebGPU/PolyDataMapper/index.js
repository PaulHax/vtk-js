import * as macro from 'vtk.js/Sources/macros';
import vtkWebGPUBufferManager from 'vtk.js/Sources/Rendering/WebGPU/BufferManager';
import vtkWebGPUCellArrayMapper from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper';
import vtkViewNode from 'vtk.js/Sources/Rendering/SceneGraph/ViewNode';

import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';
import {
  collectDataSetObjects,
  countSlowPath,
  isVerifyingChanges,
  newChangeWatcher,
  throwMissedChange,
} from 'vtk.js/Sources/Rendering/WebGPU/Helpers/ChangeWatcher';

import { vtkErrorMacro } from 'vtk.js/Sources/macros';

const { PrimitiveTypes } = vtkWebGPUBufferManager;

// ----------------------------------------------------------------------------
// vtkWebGPUPolyDataMapper methods
// ----------------------------------------------------------------------------

function vtkWebGPUPolyDataMapper(publicAPI, model) {
  // Set our className
  model.classHierarchy.push('vtkWebGPUPolyDataMapper');

  publicAPI.createCellArrayMapper = () =>
    vtkWebGPUCellArrayMapper.newInstance();

  publicAPI.buildPass = (prepass) => {
    if (prepass) {
      // View nodes keep their parent for life.
      if (model.actorParent !== model._parent) {
        model.WebGPUActor = publicAPI.getFirstAncestorOfType('vtkWebGPUActor');
        model.actorParent = model._parent;
        model.watcher.setCounter(
          model.WebGPUActor?.getSubtreeChanges?.() ?? null
        );
      }
      const mapper = model.renderable;
      // A mapper that is not static updates its upstream pipeline in every
      // frame, which can change its input without a modified event.
      // Subclasses depend on more than what is watched here.
      const actorVersion = model.WebGPUActor?.getChangeVersion?.() ?? null;
      model.watchable =
        actorVersion !== null &&
        mapper.getClassName() === 'vtkMapper' &&
        model.classHierarchy[model.classHierarchy.length - 1] ===
          'vtkWebGPUPolyDataMapper' &&
        (mapper.getStatic() || !mapper.getInputConnection(0));
      if (!mapper.getStatic()) {
        mapper.update();
      }

      const poly = mapper.getInputData();
      if (
        model.watchable &&
        model.watching &&
        poly === model.input &&
        model.builtVersion === model.watcher.getVersion() &&
        model.builtActorVersion === actorVersion
      ) {
        if (isVerifyingChanges()) {
          verifyUnchanged(poly);
        }
        return;
      }
      countSlowPath();
      model.input = poly;
      model.inputMTime = poly?.getMTime();

      // The mapped colors depend only on the mapper, its lookup table and
      // the input.
      const mapperMTime = model.renderable.getMTime();
      const colorInputs = model.colorInputs;
      if (
        colorInputs[0] !== poly ||
        colorInputs[1] !== model.inputMTime ||
        colorInputs[2] !== mapperMTime
      ) {
        model.renderable.mapScalars(poly, 1.0);
        colorInputs[0] = poly;
        colorInputs[1] = model.inputMTime;
        colorInputs[2] = model.renderable.getMTime();
      }

      publicAPI.updateCellArrayMappers(poly);

      if (model.watchable) {
        model.watcher.watch(
          collectDataSetObjects(poly, [
            mapper,
            mapper.getLookupTable(),
            ...mapper.getClippingPlanes(),
          ])
        );
        model.watching = true;
        readPolledTimes(poly, model.builtTimes);
      }
      model.watcher.signal();
      model.builtVersion = model.watcher.getVersion();
      model.builtActorVersion = actorVersion;
    }
  };

  function readPolledTimes(poly, times) {
    const mapper = model.renderable;
    times.length = 0;
    times.push(
      poly?.getMTime(),
      mapper.getMTime(),
      mapper.getLookupTable().getMTime(),
      mapper.getClippingPlanesMTime(),
      model.WebGPUActor.getRenderable().getProperty().getEdgeVisibility()
    );
    return times;
  }

  // Polls what the watchers replace and throws when it changed unseen.
  function verifyUnchanged(poly) {
    const times = readPolledTimes(poly, []);
    if (times.some((time, i) => time !== model.builtTimes[i])) {
      throwMissedChange('The input or the mapper of a poly data mapper');
    }
  }

  publicAPI.isPreparedFor = (renderEncoder) => {
    for (let i = 0; i < model.children.length; i++) {
      if (!model.children[i].isPreparedFor?.(renderEncoder)) {
        return false;
      }
    }
    return true;
  };

  publicAPI.registerPrepared = (renderEncoder) => {
    for (let i = 0; i < model.children.length; i++) {
      model.children[i].registerPrepared(renderEncoder);
    }
  };

  // Changes whenever the mapper, its lookup table, its clipping planes or
  // its input is modified or replaced, or null when the mapper updates an
  // upstream pipeline in every frame.
  publicAPI.getChangeVersion = () =>
    model.watchable ? model.watcher.getVersion() : null;

  // An upstream pipeline can give a static mapper a new input object
  // without modifying the mapper.
  publicAPI.isInputUnchanged = () =>
    model.renderable.getInputData() === model.input;

  function releaseWatcher() {
    model.watcher.release();
    model.watching = false;
  }

  publicAPI.releaseGraphicsResources = () => {
    releaseWatcher();
  };

  const superDelete = publicAPI.delete;
  publicAPI.delete = () => {
    releaseWatcher();
    superDelete();
  };

  // The cell array mappers are leaves with the default traversal, which
  // calls their handler of the pass before and after their (no) children,
  // so the handler is called here directly.
  publicAPI.traverse = (renderPass) => {
    const traverseOperation = renderPass.getTraverseOperation();
    const customTraverse = publicAPI[traverseOperation];
    if (customTraverse) {
      customTraverse(renderPass);
      return;
    }
    const operation = renderPass.getOperation();
    const handler = publicAPI[operation];
    handler?.(true, renderPass);
    for (let i = 0; i < model.children.length; i++) {
      const child = model.children[i];
      const childTraverse = child[traverseOperation];
      if (childTraverse) {
        childTraverse(renderPass);
      } else {
        const childHandler = child[operation];
        if (childHandler) {
          childHandler(true, renderPass);
          childHandler(false, renderPass);
        }
      }
    }
    handler?.(false, renderPass);
  };

  // The modified time of a data set, read once per frame for the input in
  // the build pass. The passes that follow the build pass in the same
  // render use it, as nothing modifies the input between them.
  publicAPI.getDataSetMTime = (dataSet) =>
    dataSet === model.input ? model.inputMTime : dataSet?.getMTime();

  publicAPI.updateCellArrayMappers = (poly) => {
    if (!poly) {
      vtkErrorMacro('No input!');
      return;
    }

    // The cell array mappers depend on the cell arrays of the input and on
    // the edge visibility only.
    const edgeVisibility = model.WebGPUActor.getRenderable()
      .getProperty()
      .getEdgeVisibility();
    const cellInputs = model.cellInputs;
    const polyMTime = publicAPI.getDataSetMTime(poly);
    if (
      cellInputs[0] === poly &&
      cellInputs[1] === polyMTime &&
      cellInputs[2] === edgeVisibility &&
      cellInputs[3] === model.renderable
    ) {
      return;
    }
    cellInputs[0] = poly;
    cellInputs[1] = polyMTime;
    cellInputs[2] = edgeVisibility;
    cellInputs[3] = model.renderable;

    const prims = [
      poly.getVerts(),
      poly.getLines(),
      poly.getPolys(),
      poly.getStrips(),
    ];

    // we instantiate a cell array mapper for each cellArray that has cells
    // and they handle the rendering of that cell array
    const cellMappers = [];
    let cellOffset = 0;
    // Handle all primitive types including strips
    for (
      let i = PrimitiveTypes.Points;
      i <= PrimitiveTypes.TriangleStrips;
      i++
    ) {
      if (prims[i].getNumberOfValues() > 0) {
        if (!model.primitives[i]) {
          model.primitives[i] = publicAPI.createCellArrayMapper();
        }
        const cellMapper = model.primitives[i];
        cellMapper.setCellArray(prims[i]);
        cellMapper.setCurrentInput(poly);
        cellMapper.setCellOffset(cellOffset);
        cellMapper.setPrimitiveType(i);
        cellMapper.setRenderable(model.renderable);
        cellOffset += prims[i].getNumberOfCells();
        cellMappers.push(cellMapper);
      } else {
        model.primitives[i] = null;
      }
    }

    // Handle edge visibility for both triangles and triangle strips
    if (model.WebGPUActor.getRenderable().getProperty().getEdgeVisibility()) {
      // Handle triangle edges
      if (prims[PrimitiveTypes.Triangles].getNumberOfValues() > 0) {
        const i = PrimitiveTypes.TriangleEdges;
        if (!model.primitives[i]) {
          model.primitives[i] = publicAPI.createCellArrayMapper();
        }
        const cellMapper = model.primitives[i];
        cellMapper.setCellArray(prims[PrimitiveTypes.Triangles]);
        cellMapper.setCurrentInput(poly);
        cellMapper.setCellOffset(
          model.primitives[PrimitiveTypes.Triangles].getCellOffset()
        );
        cellMapper.setPrimitiveType(i);
        cellMapper.setRenderable(model.renderable);
        cellMappers.push(cellMapper);
      } else {
        model.primitives[PrimitiveTypes.TriangleEdges] = null;
      }

      // Handle triangle strip edges
      if (prims[PrimitiveTypes.TriangleStrips].getNumberOfValues() > 0) {
        const i = PrimitiveTypes.TriangleStripEdges;
        if (!model.primitives[i]) {
          model.primitives[i] = publicAPI.createCellArrayMapper();
        }
        const cellMapper = model.primitives[i];
        cellMapper.setCellArray(prims[PrimitiveTypes.TriangleStrips]);
        cellMapper.setCurrentInput(poly);
        cellMapper.setCellOffset(
          model.primitives[PrimitiveTypes.TriangleStrips].getCellOffset()
        );
        cellMapper.setPrimitiveType(i);
        cellMapper.setRenderable(model.renderable);
        cellMappers.push(cellMapper);
      } else {
        model.primitives[PrimitiveTypes.TriangleStripEdges] = null;
      }
    }

    publicAPI.prepareNodes();
    publicAPI.addMissingChildren(cellMappers);
    publicAPI.removeUnusedNodes();
  };
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

const DEFAULT_VALUES = {
  primitives: null,
};

// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);

  // Inheritance
  vtkViewNode.extend(publicAPI, model, initialValues);

  model.primitives = [];
  // input, input mtime, edge visibility, renderable of the cell mappers
  model.cellInputs = [];
  // input, input mtime, mapper mtime of the mapped colors
  model.colorInputs = [];
  model.input = null;
  model.inputMTime = undefined;
  // the parent node the WebGPU actor was found from
  model.actorParent = null;
  // the mapper, its lookup table and clipping planes, and the input
  model.watcher = newChangeWatcher();
  model.watching = false;
  model.watchable = false;
  model.builtVersion = null;
  model.builtActorVersion = null;
  // the modified times that the watchers replace, read when verifying
  model.builtTimes = [];

  // Object methods
  vtkWebGPUPolyDataMapper(publicAPI, model);
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(extend, 'vtkWebGPUPolyDataMapper');

// ----------------------------------------------------------------------------

export default { newInstance, extend };

// Register ourself to WebGPU backend if imported
registerOverride('vtkMapper', newInstance);
