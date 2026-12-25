import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkImageMapper from 'vtk.js/Sources/Rendering/Core/ImageMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;

// A label map with one voxel for each canvas pixel. The label covers the
// middle half of each axis and shows only its outline, in white.
function createScene(gc) {
  const inLabel = (i) => i >= SIZE / 4 && i < (3 * SIZE) / 4;
  const imageData = gc.registerResource(vtkImageData.newInstance());
  imageData.setDimensions(SIZE, SIZE, 1);
  imageData.getPointData().setScalars(
    vtkDataArray.newInstance({
      values: Uint8Array.from({ length: SIZE * SIZE }, (_, i) =>
        inLabel(i % SIZE) && inLabel(Math.floor(i / SIZE)) ? 1 : 0
      ),
    })
  );
  const mapper = gc.registerResource(vtkImageMapper.newInstance());
  mapper.setInputData(imageData);
  const slice = gc.registerResource(vtkImageSlice.newInstance());
  slice.setMapper(mapper);

  const color = gc.registerResource(vtkColorTransferFunction.newInstance());
  color.addRGBPoint(0, 0, 0, 0);
  color.addRGBPoint(1, 1, 1, 1);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(0, 0);
  opacity.addPoint(1, 0);
  const property = slice.getProperty();
  property.setRGBTransferFunction(0, color);
  property.setPiecewiseFunction(0, opacity);
  property.setInterpolationTypeToNearest();
  property.setUseLookupTableScalarRange(true);
  property.setUseLabelOutline(true);
  property.setLabelOutlineOpacity(1);

  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  renderer.addActor(slice);
  const camera = renderer.getActiveCamera();
  const center = (SIZE - 1) / 2;
  camera.setParallelProjection(true);
  camera.setParallelScale(SIZE / 2);
  camera.setFocalPoint(center, center, 0);
  camera.setPosition(center, center, 10);
  camera.setClippingRange(1, 20);

  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  const forwardPass = gc.registerResource(vtkWebGPUForwardPass.newInstance());
  view.setRenderPasses([forwardPass]);

  // The outline pixels in the middle row and in the middle column, which both
  // cross two sides of the outline.
  return async (thickness, reduction) => {
    property.setLabelOutlineThickness([thickness]);
    forwardPass.setImageReductionFactor(reduction);
    const captured = view.captureNextImage();
    renderWindow.render();
    const { data } = await testUtils.getImageDataFromURI(await captured);
    const isOutline = (x, y) => data[4 * (y * SIZE + x)] > 127;
    const pixels = Array.from({ length: SIZE }, (_, i) => i);
    return {
      row: pixels.filter((x) => isOutline(x, SIZE / 2)).length,
      column: pixels.filter((y) => isOutline(SIZE / 2, y)).length,
    };
  };
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU label outlines are as thick with an image reduction factor',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const countOutline = createScene(gc);
    for (const reduction of [1, 2, 4]) {
      expect(await countOutline(4, reduction), `factor ${reduction}`).toEqual({
        row: 8,
        column: 8,
      });
    }
    // An outline thinner than a pixel of the reduced image has one such pixel.
    expect(await countOutline(1, 1)).toEqual({ row: 2, column: 2 });
    expect(await countOutline(1, 4)).toEqual({ row: 8, column: 8 });
  }
);
