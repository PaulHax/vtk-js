import { expect, it } from 'vitest';
import { mat4 } from 'gl-matrix';

import vtk from 'vtk.js/Sources/vtk';
import vtkLight from 'vtk.js/Sources/Rendering/Core/Light';

const MATRIX = mat4.fromTranslation(mat4.create(), [1, 2, 3]);

it('vtkLight clears its transform matrix when its type changes', () => {
  const light = vtkLight.newInstance();
  light.setTransformMatrix(MATRIX);

  light.setLightType('SceneLight');
  expect(light.getTransformMatrix(), 'same type').toBe(MATRIX);

  light.setLightType('HeadLight');
  expect(light.getTransformMatrix(), 'other type').toBe(null);
});

it('vtkLight keeps a transform matrix that comes with its type', () => {
  [
    { lightType: 'HeadLight', transformMatrix: MATRIX },
    { transformMatrix: MATRIX, lightType: 'HeadLight' },
  ].forEach((properties) => {
    const light = vtkLight.newInstance();
    light.set(properties);
    expect(light.get('lightType', 'transformMatrix')).toEqual(properties);

    const restored = vtk(light.getState());
    expect(restored.getLightType()).toBe('HeadLight');
    expect(restored.getTransformMatrix()).toEqual(Array.from(MATRIX));
  });
});
