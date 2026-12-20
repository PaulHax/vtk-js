import { it, expect } from 'vitest';

import testUtils from 'vtk.js/Sources/Testing/testUtils';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageMapper from 'vtk.js/Sources/Rendering/Core/ImageMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';

const dims = [32, 32];

function countColors({ data }) {
  return new Set(new Uint32Array(data.buffer)).size;
}

function countDifferingPixels(a, b) {
  if (a.width !== b.width || a.height !== b.height) {
    return Math.max(a.data.length, b.data.length) / 4;
  }
  const pixelsA = new Uint32Array(a.data.buffer);
  const pixelsB = new Uint32Array(b.data.buffer);
  return pixelsA.reduce(
    (count, pixel, i) => (pixel === pixelsB[i] ? count : count + 1),
    0
  );
}

// Left half holds label 1, right half label 2, with a background border.
function createSlice(gc) {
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
  return actor;
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['transfer functions', false],
  ['a label outline', true],
])(
  'Test WebGPU ImageMapper draws a slice with %s the same after a graphics release',
  async (_name, useLabelOutline) => {
    const gc = testUtils.createGarbageCollector();
    const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
    const renderer = gc.registerResource(vtkRenderer.newInstance());
    renderWindow.addRenderer(renderer);
    renderer.setBackground(0.3, 0.3, 0.3);

    const actor = createSlice(gc);
    if (useLabelOutline) {
      actor.getProperty().setUseLabelOutline(true);
      actor.getProperty().setLabelOutlineThickness([2, 4]);
      actor.getProperty().setLabelOutlineOpacity([1.0, 0.9]);
    }
    renderer.addActor(actor);
    renderer.getActiveCamera().setParallelProjection(true);
    renderer.resetCamera();

    // The view does not own its configuration, so the device outlives the
    // release and the same one draws both images.
    const configuration = vtkWebGPUConfiguration.newInstance();
    const view = gc.registerResource(
      renderWindow.newAPISpecificView('WebGPU', {
        webGPUConfiguration: configuration,
      })
    );
    view.setContainer(testUtils.createRenderContainer(gc));
    renderWindow.addView(view);
    view.setSize(200, 200);

    try {
      const beforeRelease = view.captureNextImage();
      renderWindow.render();
      const expected = await testUtils.getImageDataFromURI(await beforeRelease);
      expect(countColors(expected)).toBeGreaterThan(2);

      view.releaseGraphicsResources();

      const device = configuration.getDevice();
      device.pushErrorScope('validation');
      const afterRelease = view.captureNextImage();
      renderWindow.render();
      const image = await testUtils.getImageDataFromURI(await afterRelease);
      const error = await device.popErrorScope();
      expect(error?.message).toBeUndefined();
      const differing = countDifferingPixels(image, expected);
      expect(differing, `${differing} pixels differ`).toBe(0);
    } finally {
      gc.releaseResources();
      configuration.finalize();
      configuration.delete();
    }
  }
);
