import { it } from 'vitest';

import { expectSameWebGPUImageAfterRelease } from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageMapper from 'vtk.js/Sources/Rendering/Core/ImageMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';

const dims = [32, 32];

// Left half holds label 1, right half label 2, with a background border.
function createSlice(gc, useLabelOutline) {
  const values = new Uint8Array(dims[0] * dims[1]);
  for (let j = 4; j < dims[1] - 4; j++) {
    for (let i = 4; i < dims[0] - 4; i++) {
      values[i + dims[0] * j] = i < dims[0] / 2 ? 1 : 2;
    }
  }
  const imageData = gc.registerResource(vtkImageData.newInstance());
  imageData.setDimensions(dims[0], dims[1], 1);
  imageData
    .getPointData()
    .setScalars(vtkDataArray.newInstance({ numberOfComponents: 1, values }));

  const mapper = gc.registerResource(vtkImageMapper.newInstance());
  mapper.setInputData(imageData);
  const actor = gc.registerResource(vtkImageSlice.newInstance());
  actor.setMapper(mapper);

  const color = gc.registerResource(vtkColorTransferFunction.newInstance());
  color.addRGBPoint(0, 0, 0, 1);
  color.addRGBPoint(1, 1, 0, 0);
  color.addRGBPoint(2, 0, 1, 0);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(0, 0.2);
  opacity.addPoint(2, 0.8);

  const property = actor.getProperty();
  property.setRGBTransferFunction(color);
  property.setPiecewiseFunction(opacity);
  property.setUseLookupTableScalarRange(true);
  property.setInterpolationTypeToNearest();
  property.setUseLabelOutline(useLabelOutline);
  property.setLabelOutlineThickness([2, 4]);
  property.setLabelOutlineOpacity([1.0, 0.9]);
  return actor;
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['transfer functions', 'the same device', false, true],
  ['transfer functions', 'a new device', false, false],
  ['a label outline', 'the same device', true, true],
  ['a label outline', 'a new device', true, false],
])(
  'Test WebGPU ImageMapper draws a slice with %s the same after a graphics release, on %s',
  (_look, _device, useLabelOutline, keepDevice) =>
    expectSameWebGPUImageAfterRelease(
      (gc) => createSlice(gc, useLabelOutline),
      { keepDevice }
    )
);
