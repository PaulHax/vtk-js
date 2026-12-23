import { it, expect } from 'vitest';

import macro from 'vtk.js/Sources/macros';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageMapper from 'vtk.js/Sources/Rendering/Core/ImageMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';

const sideLen = 32;
const viewSize = 200;

// The first component grows along x, the second along y.
function createScalars(ArrayType, numberOfComponents = 1) {
  const values = ArrayType.from(
    { length: sideLen * sideLen * numberOfComponents },
    (_, index) => {
      const pixel = Math.floor(index / numberOfComponents);
      return index % numberOfComponents
        ? 2 * Math.floor(pixel / sideLen)
        : 2 * (pixel % sideLen);
    }
  );
  return vtkDataArray.newInstance({ numberOfComponents, values });
}

function createImage(gc, ArrayType, origin) {
  const imageData = gc.registerResource(vtkImageData.newInstance({ origin }));
  imageData.setDimensions(sideLen, sideLen, 1);
  imageData.getPointData().setScalars(createScalars(ArrayType));
  return imageData;
}

// A source that outputs one of its images, like the frames of a time series.
function createImageSeries(images) {
  const publicAPI = {};
  const model = { index: 0 };
  macro.obj(publicAPI, model);
  macro.algo(publicAPI, model, 0, 1);
  macro.setGet(publicAPI, model, ['index']);
  publicAPI.requestData = (_inData, outData) => {
    outData[0] = images[model.index];
  };
  return publicAPI;
}

function createScene(gc) {
  const images = [
    createImage(gc, Uint8Array, [0, 0, 0]),
    createImage(gc, Int16Array, [8, 0, 0]),
  ];
  const series = gc.registerResource(createImageSeries(images));
  const mapper = gc.registerResource(vtkImageMapper.newInstance());
  mapper.setInputConnection(series.getOutputPort());
  const actor = gc.registerResource(vtkImageSlice.newInstance());
  actor.setMapper(mapper);
  const property = actor.getProperty();
  property.setIndependentComponents(true);
  property.setColorWindow(2 * sideLen);
  property.setColorLevel(sideLen);

  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  renderer.addActor(actor);
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  renderer.resetCamera();

  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, viewSize));
  renderWindow.addView(view);
  view.setSize(viewSize, viewSize);

  const render = async () => {
    const captured = view.captureNextImage();
    renderWindow.render();
    return testUtils.getImageDataFromURI(await captured);
  };
  return { actor, camera, imageData: images[0], render, series };
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  [
    'scalars with more components',
    ({ imageData }) =>
      imageData.getPointData().setScalars(createScalars(Uint8Array, 2)),
  ],
  ['the origin of its image', ({ imageData }) => imageData.setOrigin(8, 0, 0)],
  ['the position of its actor', ({ actor }) => actor.setPosition(8, 0, 0)],
  [
    // The renderer moves its origin when the camera travels far relative to
    // the depth of the clipping range.
    'a camera that moves the stabilized center',
    ({ camera }) => {
      camera.setFocalPoint(24, 16, 0);
      camera.setPosition(24, 16, 10);
      camera.setClippingRange(9.9, 10.1);
    },
  ],
  [
    'an older image from its input connection',
    ({ series }) => series.setIndex(1),
  ],
])('Test WebGPU ImageMapper follows %s', async (_name, change) => {
  const gc = testUtils.createGarbageCollector();
  const scene = createScene(gc);
  const before = await scene.render();
  change(scene);
  const after = await scene.render();

  // A scene that never drew the initial state has nothing stale to draw.
  const reference = createScene(gc);
  change(reference);
  const expected = await reference.render();

  expect(countDifferingPixels(before, expected)).toBeGreaterThan(0);
  expect(countDifferingPixels(after, expected)).toBe(0);
});
