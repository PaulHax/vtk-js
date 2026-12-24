import { it, expect } from 'vitest';

import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageMapper from 'vtk.js/Sources/Rendering/Core/ImageMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';

const dims = [40, 30];
const viewSize = 400;
const outlineThickness = [1, 5];

// Label 1 on the left, label 2 on the right, background in between.
function createLabels(ArrayType) {
  const values = new ArrayType(dims[0] * dims[1]);
  for (let j = 5; j < 25; j++) {
    values.fill(1, 4 + dims[0] * j, 16 + dims[0] * j);
    values.fill(2, 24 + dims[0] * j, 36 + dims[0] * j);
  }
  return vtkDataArray.newInstance({ numberOfComponents: 1, values });
}

// Label 1 is red and label 2 green, each with its own outline thickness. The
// outline is opaque and the inside is not, so only outline pixels are
// saturated.
function createLabelmapScene(gc, ArrayType) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  renderer.setBackground(0, 0, 0);

  const imageData = gc.registerResource(vtkImageData.newInstance());
  imageData.setDimensions(dims[0], dims[1], 1);
  imageData.getPointData().setScalars(createLabels(ArrayType));

  const mapper = gc.registerResource(vtkImageMapper.newInstance());
  mapper.setInputData(imageData);
  const actor = gc.registerResource(vtkImageSlice.newInstance());
  actor.setMapper(mapper);

  // Flat around each label, so every scalar type looks up the same color.
  const color = gc.registerResource(vtkColorTransferFunction.newInstance());
  color.addRGBPoint(0, 0, 0, 0);
  color.addRGBPoint(0.5, 1, 0, 0);
  color.addRGBPoint(1.4, 1, 0, 0);
  color.addRGBPoint(1.6, 0, 1, 0);
  color.addRGBPoint(2.5, 0, 1, 0);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(0, 0);
  opacity.addPoint(0.5, 0.25);
  opacity.addPoint(2.5, 0.25);

  const property = actor.getProperty();
  property.setRGBTransferFunction(color);
  property.setPiecewiseFunction(opacity);
  property.setUseLookupTableScalarRange(true);
  property.setInterpolationTypeToNearest();
  property.setUseLabelOutline(true);
  property.setLabelOutlineThickness(outlineThickness);
  property.setLabelOutlineOpacity(1.0);

  renderer.addActor(actor);
  renderer.getActiveCamera().setParallelProjection(true);
  renderer.resetCamera();

  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, viewSize));
  renderWindow.addView(view);
  view.setSize(viewSize, viewSize);
  return { renderWindow, view, imageData, property };
}

async function renderPixels({ renderWindow, view }) {
  const captured = view.captureNextImage();
  renderWindow.render();
  return testUtils.getImageDataFromURI(await captured);
}

async function renderLabelmap(ArrayType) {
  const gc = testUtils.createGarbageCollector();
  try {
    return await renderPixels(createLabelmapScene(gc, ArrayType));
  } finally {
    gc.releaseResources();
  }
}

let uint8Render;
function renderUint8Labelmap() {
  uint8Render ??= renderLabelmap(Uint8Array);
  return uint8Render;
}

// Saturated red and green pixel counts along the middle row of the image.
function countOutlinePixels({ data, width, height }) {
  const row = Math.floor(height / 2) * width * 4;
  let red = 0;
  let green = 0;
  for (let i = row; i < row + width * 4; i += 4) {
    if (data[i] > 250 && data[i + 1] < 5) {
      red++;
    } else if (data[i + 1] > 250 && data[i] < 5) {
      green++;
    }
  }
  return { red, green };
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['16-bit', Uint16Array],
  ['signed 16-bit', Int16Array],
  ['float', Float32Array],
])(
  'Test WebGPU ImageMapper outlines each label of a %s labelmap with its own thickness',
  async (_name, ArrayType) => {
    const pixels = await renderLabelmap(ArrayType);

    // The middle row crosses both outlines the same number of times.
    const { red, green } = countOutlinePixels(pixels);
    expect(red).toBeGreaterThan(0);
    expect(green * outlineThickness[0]).toBe(red * outlineThickness[1]);
    expect(countDifferingPixels(pixels, await renderUint8Labelmap())).toBe(0);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU ImageMapper outlines labels the same after their scalar type changes',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = createLabelmapScene(gc, Uint8Array);
      const expected = await renderPixels(scene);

      scene.imageData.getPointData().setScalars(createLabels(Int16Array));
      scene.imageData.modified();
      expect(countDifferingPixels(await renderPixels(scene), expected)).toBe(0);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU ImageMapper outlines labels the same after the outline was off',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = createLabelmapScene(gc, Uint8Array);
      const expected = await renderPixels(scene);

      scene.property.setUseLabelOutline(false);
      const filled = await renderPixels(scene);
      expect(countDifferingPixels(filled, expected)).toBeGreaterThan(0);

      scene.property.setUseLabelOutline(true);
      expect(countDifferingPixels(await renderPixels(scene), expected)).toBe(0);
    } finally {
      gc.releaseResources();
    }
  }
);
