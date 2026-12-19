import { it, expect } from 'vitest';
import vtkCellArray from 'vtk.js/Sources/Common/Core/CellArray';
import { VtkDataTypes } from 'vtk.js/Sources/Common/Core/DataArray/Constants';

it('Test cell array constructor', () => {
  // Empty cell arrays are allowed (empty=true in DEFAULT_VALUES)
  const emptyCellArray = vtkCellArray.newInstance();
  expect(emptyCellArray.getDataType(), 'empty init data type').toBe(
    VtkDataTypes.UNSIGNED_INT
  );
  expect(emptyCellArray.getNumberOfCells(), 'empty init number of cells').toBe(
    0
  );

  const uintCellArray = vtkCellArray.newInstance({ values: [3, 0, 1, 2] });
  expect(uintCellArray.getDataType(), 'uint init data type').toBe(
    VtkDataTypes.UNSIGNED_INT
  );
  expect(uintCellArray.getNumberOfCells(), 'uint init number of cells').toBe(1);

  const charCellArray = vtkCellArray.newInstance({
    dataType: VtkDataTypes.CHAR,
    values: [3, 0, 1, 2],
  });
  expect(charCellArray.getDataType(), 'char init data type').toBe(
    VtkDataTypes.CHAR
  );
  expect(charCellArray.getNumberOfCells(), 'char init number of cells').toBe(1);
});

it('Test vtkCellArray insertNextCell', () => {
  const cellArray = vtkCellArray.newInstance({
    dataType: 'Uint16Array',
    empty: true,
    numberOfComponents: 1,
  });
  cellArray.insertNextCell([0, 1, 2]);
  expect(
    cellArray.getNumberOfCells(),
    'number of cells after first insertNextCell'
  ).toBe(1);
  expect(cellArray.getData(), 'getData after first insertNextCell').toEqual(
    Uint16Array.from([3, 0, 1, 2])
  );
  cellArray.insertNextCell([3, 4, 5, 6]);
  expect(
    cellArray.getNumberOfCells(),
    'number of cells after second insertNextCell'
  ).toBe(2);
  expect(cellArray.getData(), 'getData after second insertNextCell').toEqual(
    Uint16Array.from([3, 0, 1, 2, 4, 3, 4, 5, 6])
  );
});

it('refreshes cell counts and sizes when connectivity changes', () => {
  const cells = vtkCellArray.newInstance({ values: [3, 0, 1, 2] });
  expect(cells.getNumberOfCells()).toBe(1);
  expect(cells.getCellSizes()).toEqual([3]);

  cells.getData()[0] = 1;
  cells.dataChange();
  expect(cells.getNumberOfCells()).toBe(2);
  expect(cells.getCellSizes()).toEqual([1, 1]);
  expect(cells.getMaxCellSize()).toBe(1);

  cells.setValue(0, 3);
  expect(cells.getCellSizes()).toEqual([3]);
  expect(cells.getNumberOfCells()).toBe(1);
});

it('reports current connectivity to observers during replacement and append', () => {
  const cells = vtkCellArray.newInstance({ values: [3, 0, 1, 2] });
  expect(cells.getNumberOfCells()).toBe(1);
  expect(cells.getCellSizes()).toEqual([3]);

  const observed = [];
  cells.onModified(() => {
    observed.push([cells.getNumberOfCells(), ...cells.getCellSizes()]);
  });
  cells.setData(new Uint32Array([1, 0, 1, 2]));
  expect(cells.insertNextCell([3, 4])).toBe(2);
  expect(observed).toEqual([
    [2, 1, 1],
    [3, 1, 1, 2],
  ]);
  expect(cells.getCellSizes()).toEqual([1, 1, 2]);
});

it('keeps cell sizes independent when copying and appending cells', () => {
  const source = vtkCellArray.newInstance({ values: [2, 0, 1] });
  const copy = vtkCellArray.newInstance();
  expect(source.getCellSizes()).toEqual([2]);
  copy.deepCopy(source);
  expect(copy.insertNextCell([2])).toBe(1);
  expect(copy.getCellSizes()).toEqual([2, 1]);
  expect(source.getCellSizes()).toEqual([2]);

  copy.deepCopy(vtkCellArray.newInstance({ values: [1, 3] }));
  expect(copy.getNumberOfCells()).toBe(1);
  expect(copy.getCellSizes()).toEqual([1]);
});
