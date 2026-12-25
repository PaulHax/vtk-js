import { it, expect } from 'vitest';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkFillHolesFilter from 'vtk.js/Sources/Filters/Modeling/FillHolesFilter';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';

// Two line segments with a color per point and per segment
function createLines() {
  const polyData = vtkPolyData.newInstance();
  polyData.getPoints().setData(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]));
  polyData.getLines().setData(new Uint32Array([2, 0, 1, 2, 1, 2]));
  ['getPointData', 'getCellData'].forEach((getAttributes) => {
    const isPointData = getAttributes === 'getPointData';
    polyData[getAttributes]().setScalars(
      vtkDataArray.newInstance({
        name: 'colors',
        values: new Float32Array(isPointData ? [1, 2, 3] : [4, 5]),
      })
    );
  });
  return polyData;
}

const describeMesh = (polyData) => ({
  points: Array.from(polyData.getPoints().getData()),
  lines: Array.from(polyData.getLines().getData()),
  polys: polyData.getNumberOfPolys(),
  pointColors: Array.from(polyData.getPointData().getScalars().getData()),
  cellColors: Array.from(polyData.getCellData().getScalars().getData()),
});

it('vtkFillHolesFilter keeps a mesh without polygons that it had before', () => {
  const lines = createLines();
  const expected = describeMesh(lines);
  const sphere = vtkSphereSource.newInstance().getOutputData();
  const numberOfPolys = sphere.getNumberOfPolys();
  const filter = vtkFillHolesFilter.newInstance({ holeSize: 0 });

  filter.setInputData(lines);
  expect(describeMesh(filter.getOutputData())).toEqual(expected);

  filter.setHoleSize(5);
  expect(describeMesh(filter.getOutputData())).toEqual(expected);
  expect(describeMesh(lines)).toEqual(expected);

  filter.setInputData(sphere);
  expect(filter.getOutputData().getNumberOfPolys()).toBe(numberOfPolys);
  expect(describeMesh(lines)).toEqual(expected);

  filter.setInputData(lines);
  expect(describeMesh(filter.getOutputData())).toEqual(expected);
  expect(sphere.getNumberOfPolys()).toBe(numberOfPolys);
});
