import { it, expect } from 'vitest';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPoints from 'vtk.js/Sources/Common/Core/Points';
import vtkTransform from 'vtk.js/Sources/Common/Transform/Transform';

function makeArrays() {
  const input = vtkDataArray.newInstance({
    numberOfComponents: 3,
    values: new Float32Array([1, 0, 0]),
  });
  const output = vtkDataArray.newInstance({
    numberOfComponents: 3,
    values: new Float32Array(3),
  });
  return { input, output };
}

it('transformNormals marks the output array as modified', () => {
  const transform = vtkTransform.newInstance();
  transform.rotateZ(90);
  const { input, output } = makeArrays();
  expect(output.getRange(1)).toEqual([0, 0]);
  const time = output.getMTime();

  transform.transformNormals(input, output);

  expect(output.getMTime()).toBeGreaterThan(time);
  expect(output.getRange(1)).toEqual([1, 1]);
});

it('transformVectors marks the output array as modified', () => {
  const transform = vtkTransform.newInstance();
  transform.rotateZ(90);
  const { input, output } = makeArrays();
  const time = output.getMTime();

  transform.transformVectors(input, output);

  expect(output.getMTime()).toBeGreaterThan(time);
  expect(output.getRange(1)).toEqual([1, 1]);
});

it('an identity transform does not mark the output arrays as modified', () => {
  const transform = vtkTransform.newInstance();
  // A translation does not change the 3x3 part of the matrix.
  transform.translate(1, 2, 3);
  const { input, output } = makeArrays();
  const time = output.getMTime();

  transform.transformNormals(input, output);
  expect(output.getMTime()).toBe(time);

  transform.transformVectors(input, output);
  expect(output.getMTime()).toBe(time);
});

it('transformPointsNormalsVectors transforms the optional vector arrays', () => {
  const transform = vtkTransform.newInstance();
  transform.scale(2, 2, 1);
  const points = vtkPoints.newInstance();
  points.setData(new Float32Array(3), 3);
  const scaled = makeArrays();
  const kept = makeArrays();
  kept.input.setData(new Float32Array([0, 0, 1]));
  const scaledTime = scaled.output.getMTime();
  const keptTime = kept.output.getMTime();

  transform.transformPointsNormalsVectors(
    points,
    points,
    null,
    null,
    null,
    null,
    [scaled.input, kept.input],
    [scaled.output, kept.output]
  );

  expect(Array.from(scaled.output.getData())).toEqual([2, 0, 0]);
  expect(Array.from(kept.output.getData())).toEqual([0, 0, 1]);
  // Only the array whose vectors changed is marked as modified
  expect(scaled.output.getMTime()).toBeGreaterThan(scaledTime);
  expect(kept.output.getMTime()).toBe(keptTime);
});
