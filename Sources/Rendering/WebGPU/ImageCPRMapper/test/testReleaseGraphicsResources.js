import { it, expect } from 'vitest';

import testUtils from 'vtk.js/Sources/Testing/testUtils';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageCPRMapper from 'vtk.js/Sources/Rendering/Core/ImageCPRMapper';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';

const sideLen = 16;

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

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU ImageCPRMapper draws the same after a graphics release',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
    const renderer = gc.registerResource(vtkRenderer.newInstance());
    renderWindow.addRenderer(renderer);
    renderer.setBackground(0.3, 0.3, 0.3);
    renderer.addActor(createCPRSlice(gc));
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
