import { it, expect } from 'vitest';
import vtk from 'vtk.js/Sources/vtk';
import vtkArrow2DSource from 'vtk.js/Sources/Filters/Sources/Arrow2DSource';
import { ShapeType } from 'vtk.js/Sources/Filters/Sources/Arrow2DSource/Constants';

it('vtkArrow2DSource is restored from its state', () => {
  const source = vtkArrow2DSource.newInstance({
    shape: ShapeType.STAR,
    height: 2,
  });
  expect(source.getClassName()).toBe('vtkArrow2DSource');

  const restored = vtk(source.getState());

  expect(restored.isA('vtkArrow2DSource')).toBe(true);
  expect(restored.getHeight()).toBe(2);
  expect(restored.getOutputData().getBounds()).toEqual(
    source.getOutputData().getBounds()
  );
});
