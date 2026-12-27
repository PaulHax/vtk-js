import { expect, it } from 'vitest';

import {
  createTrackedRenderView,
  readCenterPixel,
} from 'vtk.js/Sources/Testing/renderTestUtils';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';

const RED = [255, 0, 0, 255];
const GRAY = [51, 51, 51, 255];

// A square with a texture, and a function that draws it and returns the color
// of its center.
function createTexturedSquare(gc) {
  const { renderer, renderWindow, view } = createTrackedRenderView(gc);
  const plane = gc.registerResource(vtkPlaneSource.newInstance());
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(plane.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  const texture = gc.registerResource(
    vtkTexture.newInstance({ resizable: true })
  );
  actor.addTexture(texture);
  renderer.addActor(actor);
  renderer.resetCamera();
  const draw = () => {
    renderWindow.render();
    return Array.from(readCenterPixel(view));
  };
  return { texture, draw };
}

function createRedCanvas() {
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 2;
  const context = canvas.getContext('2d');
  context.fillStyle = 'red';
  context.fillRect(0, 0, 2, 2);
  return canvas;
}

function createGrayImageData(gc) {
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(1, 1, 1);
  image.getPointData().setScalars(
    vtkDataArray.newInstance({
      values: Uint8Array.from(GRAY),
      numberOfComponents: 4,
    })
  );
  return image;
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'shows its canvas again when the input data is removed',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { texture, draw } = createTexturedSquare(gc);
    texture.setCanvas(createRedCanvas());
    expect(draw()).toEqual(RED);
    texture.setInputData(createGrayImageData(gc));
    expect(draw()).toEqual(GRAY);
    texture.setInputData(null);
    expect(draw()).toEqual(RED);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'shows its canvas until the filter of the input has an output',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { texture, draw } = createTexturedSquare(gc);
    let output = null;
    const outputPort = () => output;
    outputPort.filter = { shouldUpdate: () => false };

    texture.setCanvas(createRedCanvas());
    texture.setInputConnection(outputPort);
    expect(draw()).toEqual(RED);
    output = createGrayImageData(gc);
    texture.modified();
    expect(draw()).toEqual(GRAY);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'keeps its image when the input data is undefined',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { texture, draw } = createTexturedSquare(gc);
    texture.setJsImageData(new ImageData(new Uint8ClampedArray(RED), 1, 1));
    texture.setInputData(undefined);
    expect(draw()).toEqual(RED);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'shows input data that comes after an image',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { texture, draw } = createTexturedSquare(gc);
    const image = new Image();
    image.src = createRedCanvas().toDataURL();
    await image.decode();
    texture.setImage(image);
    expect(draw()).toEqual(RED);
    texture.setInputData(createGrayImageData(gc));
    expect(draw()).toEqual(GRAY);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)('takes a port that is a string', () => {
  const gc = testUtils.createGarbageCollector();
  const { texture, draw } = createTexturedSquare(gc);
  const images = { 0: createGrayImageData(gc) };
  Object.keys(images).forEach((port) =>
    texture.setInputData(images[port], port)
  );
  expect(draw()).toEqual(GRAY);
  gc.releaseResources();
});
