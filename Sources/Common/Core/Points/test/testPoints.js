import { it, expect } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import vtkPoints from 'vtk.js/Sources/Common/Core/Points';

it('Test vtkPoints instance', () => {
  expect(vtkPoints, 'Make sure the class definition exists').toBeTruthy();
  const instance = vtkPoints.newInstance({ size: 256 * 3 });
  expect(instance).toBeTruthy();
  expect(instance.getNumberOfComponents()).toBe(3);
  expect(instance.getNumberOfPoints()).toBe(256);
});

it('Test setPoint', () => {
  const points = vtkPoints.newInstance({ size: 256 * 3 });
  const p = [1.0, 2.0, 3.0];
  const q = [];

  points.setPoint(0, p[0], p[1], p[2]);
  points.getPoint(0, q);
  expect(p, 'setPoint with coords').toEqual(q);

  // NOTE: This does not work!
  // points.setPoint(1, p);
  // points.getPoint(1, q);
  // expect(p).toEqual(q);
});

it('Test incomplete point tuples are dropped', () => {
  const warnings = [];
  macro.setLoggerFunction('warn', (...args) => warnings.push(args.join(' ')));
  const points = vtkPoints.newInstance({
    numberOfComponents: 1,
    values: new Float32Array([1, 1, 1, 2, 2, 2, 3, 3, 3, 4]),
  });
  macro.setLoggerFunction('warn', console.warn);

  expect(warnings).toHaveLength(1);
  expect(points.getNumberOfComponents()).toBe(3);
  expect(points.getNumberOfPoints()).toBe(3);
  expect(points.getData()).toEqual(
    new Float32Array([1, 1, 1, 2, 2, 2, 3, 3, 3])
  );
  expect(points.getBounds()).toEqual([1, 3, 1, 3, 1, 3]);
});

it('recomputes ranges and bounds after replacing point storage', () => {
  const points = vtkPoints.newInstance({
    values: new Float32Array([1, 2, 3]),
  });
  expect(points.getBounds()).toEqual([1, 1, 2, 2, 3, 3]);

  points.setNumberOfPoints(2);
  expect(points.getRange(0)).toEqual([0, 0]);
  expect(points.getBounds()).toEqual([0, 0, 0, 0, 0, 0]);
});

it('changes point dimension independently of point count', () => {
  const points = vtkPoints.newInstance({ size: 3 });
  points.setNumberOfPoints(1, 2);
  points.setPoint(0, 4, 5);
  expect(points.getPoint(0)).toEqual([4, 5]);
  expect(points.getBounds()).toEqual([4, 4, 5, 5, 0, 0]);

  points.setNumberOfPoints(1, 2);
  expect(points.getPoint(0)).toEqual([4, 5]);
  points.setNumberOfPoints(1, 3);
  expect(points.getPoint(0)).toEqual([0, 0, 0]);
});

it('keeps 2D points when their number stays the same', () => {
  const values = Float32Array.of(1, 2, 3, 4);
  const points = vtkPoints.newInstance({ numberOfComponents: 2, values });
  points.setNumberOfPoints(2);
  expect(points.getNumberOfComponents()).toBe(2);
  expect(points.getData()).toEqual(Float32Array.of(1, 2, 3, 4));
});

it.each(['deepCopy', 'shallowCopy'])(
  'keeps point bounds independent after %s',
  (method) => {
    const source = vtkPoints.newInstance({
      values: new Float32Array([1, 2, 3]),
    });
    const original = source.getBounds();
    const copy = vtkPoints.newInstance();
    copy[method](source);
    copy.setData(new Float32Array([4, 5, 6]));
    expect(copy.getBounds()).toEqual([4, 4, 5, 5, 6, 6]);
    expect(source.getBounds()).toEqual(original);
  }
);
