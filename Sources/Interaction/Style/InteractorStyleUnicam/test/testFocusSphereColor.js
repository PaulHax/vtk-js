import { it, expect } from 'vitest';
import vtkInteractorStyleUnicam from 'vtk.js/Sources/Interaction/Style/InteractorStyleUnicam';

it('vtkInteractorStyleUnicam returns the color of its focus sphere', () => {
  const style = vtkInteractorStyleUnicam.newInstance();
  style.setFocusSphereColor(0.25, 0.5, 0.75);
  expect(style.getFocusSphereColor()).toEqual([0.25, 0.5, 0.75]);
});
