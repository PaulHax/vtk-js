import { it, expect } from 'vitest';
import vtkCellTypes from 'vtk.js/Sources/Common/DataModel/CellTypes';
import {
  CellType,
  CellTypesStrings,
} from 'vtk.js/Sources/Common/DataModel/CellTypes/Constants';

it('vtkCellTypes maps every known class name back to its type id', () => {
  CellTypesStrings.forEach((name, typeId) => {
    if (name !== 'UnknownClass') {
      expect(vtkCellTypes.getTypeIdFromClassName(name), name).toBe(typeId);
    }
  });
  expect(vtkCellTypes.getTypeIdFromClassName('vtkTriangle')).toBe(
    CellType.VTK_TRIANGLE
  );
  expect(vtkCellTypes.getTypeIdFromClassName('vtkNotACell')).toBe(-1);
});
