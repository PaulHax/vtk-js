import { it, expect } from 'vitest';

import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageProperty from 'vtk.js/Sources/Rendering/Core/ImageProperty';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import { SlabTypes } from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper/Constants';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';

const dims = [40, 30, 3];
const voxelCount = dims[0] * dims[1] * dims[2];
const viewSize = 200;

// In every slice, label 1 is on the left and label 2 on the right.
function createLabels(ArrayType) {
  const values = new ArrayType(voxelCount);
  for (let row = 0; row < dims[1] * dims[2]; row++) {
    const j = row % dims[1];
    if (j >= 5 && j < 25) {
      values.fill(1, dims[0] * row + 4, dims[0] * row + 16);
      values.fill(2, dims[0] * row + 24, dims[0] * row + 36);
    }
  }
  return values;
}

function createImage(gc, values) {
  const imageData = gc.registerResource(vtkImageData.newInstance());
  imageData.setDimensions(dims);
  imageData
    .getPointData()
    .setScalars(vtkDataArray.newInstance({ numberOfComponents: 1, values }));
  return imageData;
}

function createLabelProperty(gc, outlineThickness) {
  // Flat around each label, so every scalar type looks up the same color.
  const color = gc.registerResource(vtkColorTransferFunction.newInstance());
  color.addRGBPoint(0.5, 1, 0, 0);
  color.addRGBPoint(1.4, 1, 0, 0);
  color.addRGBPoint(1.6, 0, 1, 0);
  color.addRGBPoint(2.5, 0, 1, 0);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(0.5, 0.25);
  opacity.addPoint(1.4, 0.25);
  opacity.addPoint(1.6, 0.5);
  opacity.addPoint(2.5, 0.5);

  const property = gc.registerResource(vtkImageProperty.newInstance());
  property.setRGBTransferFunction(color);
  property.setPiecewiseFunction(opacity);
  property.setUseLookupTableScalarRange(true);
  property.setInterpolationTypeToNearest();
  property.setUseLabelOutline(true);
  property.setLabelOutlineThickness(outlineThickness);
  property.setLabelOutlineOpacity(1.0);
  return property;
}

// An overlay is an input that shows nothing, added before or after a first
// frame.
async function renderLabelmap(
  ArrayType,
  {
    underlay = false,
    overlay = null,
    slabThickness = 0,
    outlineThickness = [1, 3],
  }
) {
  const gc = testUtils.createGarbageCollector();
  try {
    const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
    const renderer = gc.registerResource(vtkRenderer.newInstance());
    renderWindow.addRenderer(renderer);
    renderer.setBackground(0, 0, 0);

    const slicePlane = gc.registerResource(vtkPlane.newInstance());
    slicePlane.setNormal(0, 0, 1);
    slicePlane.setOrigin(0, 0, 1);
    const mapper = gc.registerResource(vtkImageResliceMapper.newInstance());
    mapper.setSlicePlane(slicePlane);
    mapper.setSlabType(SlabTypes.MAX);
    mapper.setSlabThickness(slabThickness);
    if (underlay) {
      mapper.addInputData(createImage(gc, new Uint8Array(voxelCount)));
    }
    mapper.addInputData(createImage(gc, createLabels(ArrayType)));

    const actor = gc.registerResource(vtkImageSlice.newInstance());
    actor.setMapper(mapper);
    actor.setProperty(
      underlay ? 1 : 0,
      createLabelProperty(gc, outlineThickness)
    );
    const addOverlay = () => {
      const transparent = gc.registerResource(vtkImageProperty.newInstance());
      transparent.setOpacity(0);
      actor.setProperty(mapper.getNumberOfInputPorts(), transparent);
      mapper.addInputData(createImage(gc, new Uint8Array(voxelCount)));
    };
    if (overlay === 'before') {
      addOverlay();
    }
    renderer.addActor(actor);
    renderer.getActiveCamera().setParallelProjection(true);
    renderer.resetCamera();

    const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
    view.setContainer(testUtils.createRenderContainer(gc, viewSize));
    renderWindow.addView(view);
    view.setSize(viewSize, viewSize);

    const draw = async () => {
      const captured = view.captureNextImage();
      renderWindow.render();
      return testUtils.getImageDataFromURI(await captured);
    };
    if (overlay === 'after') {
      await draw();
      addOverlay();
    }
    return await draw();
  } finally {
    gc.releaseResources();
  }
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['one input', {}],
  ['an 8-bit image under the labelmap', { underlay: true }],
  ['a MAX slab', { slabThickness: 2 }],
])(
  'Test WebGPU ImageResliceMapper outlines a labelmap of any scalar type the same with %s',
  async (_name, options) => {
    const expected = await renderLabelmap(Uint8Array, options);
    // Reading the wrong label would show, as label 2 has a thicker outline.
    const evenOutlines = await renderLabelmap(Uint8Array, {
      ...options,
      outlineThickness: [1, 1],
    });
    expect(countDifferingPixels(evenOutlines, expected)).toBeGreaterThan(0);

    for (const ArrayType of [Uint16Array, Int16Array, Float32Array]) {
      const pixels = await renderLabelmap(ArrayType, options);
      expect(countDifferingPixels(pixels, expected), ArrayType.name).toBe(0);
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU ImageResliceMapper keeps the outlines when an input is added',
  async () => {
    const options = { underlay: true };
    const expected = await renderLabelmap(Uint8Array, {
      ...options,
      overlay: 'before',
    });
    const alone = await renderLabelmap(Uint8Array, options);
    expect(countDifferingPixels(alone, expected)).toBe(0);
    const pixels = await renderLabelmap(Uint8Array, {
      ...options,
      overlay: 'after',
    });
    expect(countDifferingPixels(pixels, expected)).toBe(0);
  }
);
