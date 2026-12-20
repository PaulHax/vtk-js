import { it, expect } from 'vitest';

import testUtils from 'vtk.js/Sources/Testing/testUtils';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageMapper from 'vtk.js/Sources/Rendering/Core/ImageMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';

const DIMS = 16;
const BLOCK_EXTENT = [4, 11, 4, 11, 0, 0];

function createImage(gc, value) {
  const scalars = vtkDataArray.newInstance({
    name: 'Scalars',
    values: new Uint8Array(DIMS * DIMS).fill(value),
    numberOfComponents: 1,
  });
  const imageData = gc.registerResource(vtkImageData.newInstance());
  imageData.setDimensions(DIMS, DIMS, 1);
  imageData.getPointData().setScalars(scalars);
  return imageData;
}

function writeBlock(imageData, value) {
  const values = imageData.getPointData().getScalars().getData();
  const [xmin, xmax, ymin, ymax] = BLOCK_EXTENT;
  for (let y = ymin; y <= ymax; y++) {
    values.fill(value, y * DIMS + xmin, y * DIMS + xmax + 1);
  }
}

function createScene(gc, imageData) {
  const container = gc.registerDOMElement(document.createElement('div'));
  document.querySelector('body').appendChild(container);

  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  renderer.setBackground(0, 0, 0);

  const mapper = gc.registerResource(vtkImageMapper.newInstance());
  mapper.setInputData(imageData);
  const actor = gc.registerResource(vtkImageSlice.newInstance());
  actor.getProperty().setColorWindow(255);
  actor.getProperty().setColorLevel(127);
  actor.setMapper(mapper);
  renderer.addActor(actor);

  const center = (DIMS - 1) / 2;
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setFocalPoint(center, center, 0);
  camera.setPosition(center, center, -1);
  camera.setViewUp(0, -1, 0);
  camera.setParallelScale(DIMS / 2);
  camera.setClippingRange(0.01, 1000.01);

  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(container);
  renderWindow.addView(view);
  view.setSize(128, 128);

  const capture = async () => {
    const promise = view.captureNextImage();
    renderWindow.render();
    return testUtils.getImageDataFromURI(await promise);
  };
  return { actor, capture, mapper };
}

function countDifferentPixels(image, reference) {
  let count = 0;
  for (let i = 0; i < reference.data.length; i += 4) {
    if (Math.abs(image.data[i] - reference.data[i]) > 2) {
      count++;
    }
  }
  return count;
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU streamed extents are not written into the texture of a different image',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      // The reference is a new scene that renders the final data.
      const referenceImage = createImage(gc, 30);
      writeBlock(referenceImage, 130);
      const reference = await createScene(gc, referenceImage).capture();

      const imageA = createImage(gc, 220);
      const imageB = createImage(gc, 30);
      const scene = createScene(gc, imageA);
      const first = await scene.capture();
      expect(
        countDifferentPixels(first, reference),
        'the first image is different from the final image'
      ).toBeGreaterThan(0);

      // In one frame, the mapper gets a different image of the same size and
      // type, and a block of that image is declared as a streamed update.
      scene.mapper.setInputData(imageB);
      writeBlock(imageB, 130);
      imageB.getPointData().getScalars().modified();
      scene.actor.getProperty().setUpdatedExtents([BLOCK_EXTENT]);
      const streamed = await scene.capture();

      expect(
        countDifferentPixels(streamed, reference),
        'pixels that differ from a new render of the final image'
      ).toBe(0);
    } finally {
      gc.releaseResources();
    }
  }
);
