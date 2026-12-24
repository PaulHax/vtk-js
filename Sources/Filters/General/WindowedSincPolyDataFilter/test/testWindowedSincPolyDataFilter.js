import { it, expect } from 'vitest';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';
import vtkWindowedSincPolyDataFilter from 'vtk.js/Sources/Filters/General/WindowedSincPolyDataFilter';

function createArray(name, size) {
  return vtkDataArray.newInstance({ name, values: new Float32Array(size) });
}

it('vtkWindowedSincPolyDataFilter adds the error arrays to its output only', () => {
  const input = vtkSphereSource
    .newInstance({ thetaResolution: 12, phiResolution: 12 })
    .getOutputData();
  const numberOfPoints = input.getPoints().getNumberOfPoints();
  const numberOfPolys = input.getNumberOfPolys();
  const pointArray = createArray('temperature', numberOfPoints);
  const cellArray = createArray('pressure', numberOfPolys);
  const fieldArray = createArray('time', 1);
  input.getPointData().setScalars(pointArray);
  input.getCellData().setScalars(cellArray);
  input.getFieldData().addArray(fieldArray);

  const filter = vtkWindowedSincPolyDataFilter.newInstance({
    generateErrorScalars: 1,
    generateErrorVectors: 1,
  });
  filter.setInputData(input);

  // The second update reuses the output of the first one
  [0.1, 0.05].forEach((passBand) => {
    filter.setPassBand(passBand);
    const output = filter.getOutputData();

    const before = [];
    const after = [];
    const moves = [];
    for (let i = 0; i < numberOfPoints; i++) {
      input.getPoints().getPoint(i, before);
      output.getPoints().getPoint(i, after);
      moves.push(...after.map((value, axis) => value - before[axis]));
    }
    const distances = Array.from({ length: numberOfPoints }, (_, i) =>
      Math.hypot(...moves.slice(3 * i, 3 * i + 3))
    );
    expect(Math.max(...distances)).toBeGreaterThan(0);

    const outputPointData = output.getPointData();
    const errorVectors = outputPointData.getVectors().getData();
    const errorScalars = outputPointData.getScalars().getData();
    expect(errorVectors).toEqual(new Float32Array(moves));
    distances.forEach((distance, i) =>
      expect(errorScalars[i]).toBeCloseTo(distance, 6)
    );

    // The arrays of the input are passed on
    expect(outputPointData.getArrayByName('temperature')).toBe(pointArray);
    expect(output.getCellData().getScalars()).toBe(cellArray);
    expect(output.getFieldData().getArrayByName('time')).toBe(fieldArray);
    expect(output.getNumberOfPolys()).toBe(numberOfPolys);

    // The input itself does not change
    expect(input.getPointData().getScalars()).toBe(pointArray);
    expect(input.getPointData().getVectors()).toBeFalsy();
    expect(input.getNumberOfPolys()).toBe(numberOfPolys);
  });
});
