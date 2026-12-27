import * as macro from 'vtk.js/Sources/macros';
import vtkWebGPUBufferManager from 'vtk.js/Sources/Rendering/WebGPU/BufferManager';
import vtkWebGPUCellArrayMapper from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper';
import { sameValues } from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/Helpers';
import vtkViewNode from 'vtk.js/Sources/Rendering/SceneGraph/ViewNode';

import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';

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
      }
      if (!model.renderable.getStatic()) {
        model.renderable.update();
      }

      const poly = model.renderable.getInputData();
      // The mapper keeps the colors while its scalars are the same. The time
      // of the input does not tell, as an older array can replace the scalars.
      model.renderable.mapScalars(poly, 1.0);

      publicAPI.updateCellArrayMappers(poly);
    }
  };

  // The time of the newest change of a cell array mapper
  const getCellMappersMTime = () =>
    model.primitives.reduce(
      (latest, cellMapper) => Math.max(latest, cellMapper?.getMTime() ?? 0),
      0
    );

  publicAPI.updateCellArrayMappers = (poly) => {
    if (!poly) {
      vtkErrorMacro('No input!');
      return;
    }
    model.currentInput = poly;

    // The cell array mappers depend on the cell arrays of the input and on
    // the edge visibility only. A class of an application can have changed them
    // or the children.
    const cellInputs = [
      poly,
      poly.getMTime(),
      model.WebGPUActor.getRenderable().getProperty().getEdgeVisibility(),
      model.renderable,
    ];
    if (
      sameValues(model.cellInputs, cellInputs) &&
      sameValues(model.children, model.primitives.filter(Boolean)) &&
      model._cellMappersMTime === getCellMappersMTime()
    ) {
      return;
    }
    model.cellInputs = cellInputs;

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
    model._cellMappersMTime = getCellMappersMTime();
  };
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

const DEFAULT_VALUES = {
  primitives: null,
  currentInput: null,
};

// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);

  // Inheritance
  vtkViewNode.extend(publicAPI, model, initialValues);

  model.primitives = [];
  // input, input mtime, edge visibility, renderable of the cell mappers
  model.cellInputs = [];
  // the parent node the WebGPU actor was found from
  model.actorParent = null;

  macro.get(publicAPI, model, ['currentInput']);

  // Object methods
  vtkWebGPUPolyDataMapper(publicAPI, model);
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(extend, 'vtkWebGPUPolyDataMapper');

// ----------------------------------------------------------------------------

export default { newInstance, extend };

// Register ourself to WebGPU backend if imported
registerOverride('vtkMapper', newInstance);
