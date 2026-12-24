import { it } from 'vitest';

import { expectSameWebGPUImageAfterRelease } from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageCPRMapper from 'vtk.js/Sources/Rendering/Core/ImageCPRMapper';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';

const sideLen = 16;

// A straight CPR through a volume whose values grow along the centerline.
function createCPRSlice(gc) {
  const values = new Float32Array(sideLen ** 3);
  for (let k = 0; k < sideLen; k++) {
    values.fill(k, k * sideLen ** 2, (k + 1) * sideLen ** 2);
  }
  const imageData = gc.registerResource(vtkImageData.newInstance());
  imageData.setDimensions(sideLen, sideLen, sideLen);
  imageData
    .getPointData()
    .setScalars(vtkDataArray.newInstance({ name: 'scalars', values }));

  const centerline = gc.registerResource(vtkPolyData.newInstance());
  centerline
    .getPoints()
    .setData(Float32Array.from([7.5, 7.5, 0, 7.5, 7.5, sideLen - 1]), 3);
  centerline.getLines().setData(Uint16Array.from([2, 0, 1]));

  const mapper = gc.registerResource(vtkImageCPRMapper.newInstance());
  mapper.setUseUniformOrientation(true);
  mapper.setImageData(imageData);
  mapper.setCenterlineData(centerline);
  mapper.setWidth(8);
  const actor = gc.registerResource(vtkImageSlice.newInstance());
  actor.setMapper(mapper);

  const color = gc.registerResource(vtkColorTransferFunction.newInstance());
  color.addRGBPoint(0, 0, 0, 1);
  color.addRGBPoint(sideLen - 1, 1, 0, 0);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(0, 0.2);
  opacity.addPoint(sideLen - 1, 1.0);

  const property = actor.getProperty();
  property.setRGBTransferFunction(color);
  property.setPiecewiseFunction(opacity);
  property.setUseLookupTableScalarRange(true);
  return actor;
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['the same device', true],
  ['a new device', false],
])(
  'Test WebGPU ImageCPRMapper draws the same after a graphics release, on %s',
  (_device, keepDevice) =>
    expectSameWebGPUImageAfterRelease(createCPRSlice, { keepDevice })
);
