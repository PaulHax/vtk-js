import { it, expect } from 'vitest';
import vtk from 'vtk.js/Sources/vtk';
import vtkViewFinderSource from 'vtk.js/Sources/Filters/Sources/ViewFinderSource';

it('vtkViewFinderSource is restored from its state', () => {
  const source = vtkViewFinderSource.newInstance({ radius: 3, spacing: 5 });
  expect(source.getClassName()).toBe('vtkViewFinderSource');

  const restored = vtk(source.getState());

  expect(restored.isA('vtkViewFinderSource')).toBe(true);
  expect(restored.getRadius()).toBe(3);
  expect(restored.getSpacing()).toBe(5);
  expect(restored.getOutputData().getBounds()).toEqual(
    source.getOutputData().getBounds()
  );
});
