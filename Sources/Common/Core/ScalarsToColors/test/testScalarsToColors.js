import { it, expect } from 'vitest';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkScalarsToColors from 'vtk.js/Sources/Common/Core/ScalarsToColors';
import { ColorMode } from 'vtk.js/Sources/Rendering/Core/Mapper/Constants';

it.each([
  ['byte', Uint8Array.of(9, 9, 9, 255, 9, 9, 9, 255), true],
  ['byte', Uint8Array.of(9, 9, 9, 255, 9, 9, 9, 254), false],
  ['float', Float32Array.of(0, 0, 1, 1, 0, 0, 1, 1), true],
  ['float', Float32Array.of(0, 0, 1, 1, 0, 0, 1, 0.5), false],
])(
  'vtkScalarsToColors finds whether direct RGBA %s colors are opaque',
  (_, values, expected) => {
    const colors = vtkDataArray.newInstance({ values, numberOfComponents: 4 });
    expect(
      vtkScalarsToColors
        .newInstance()
        .areScalarsOpaque(colors, ColorMode.DIRECT_SCALARS, -1)
    ).toBe(expected);
  }
);
