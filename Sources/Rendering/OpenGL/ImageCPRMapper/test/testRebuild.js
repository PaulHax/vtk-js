import { it, expect, onTestFinished } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';

import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkImageCPRMapper from 'vtk.js/Sources/Rendering/Core/ImageCPRMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';

const size = 8;

function createSlice(gc, { colorTransferFunction, piecewiseFunction }) {
  const mapper = gc.registerResource(vtkImageCPRMapper.newInstance());
  mapper.setInputData(testUtils.createImage([size, size, size], [1, 1, 1]));
  const centerline = gc.registerResource(vtkPolyData.newInstance());
  const center = size / 2;
  centerline
    .getPoints()
    .setData(Float32Array.of(center, center, 0.5, center, center, size - 1.5));
  centerline.getLines().setData(Uint16Array.of(2, 0, 1));
  mapper.setCenterlineData(centerline);
  mapper.setUseUniformOrientation(true);
  mapper.setWidth(size);
  const slice = gc.registerResource(vtkImageSlice.newInstance());
  slice.setMapper(mapper);
  slice.getProperty().setRGBTransferFunction(colorTransferFunction);
  slice.getProperty().setPiecewiseFunction(piecewiseFunction);
  return slice;
}

function createTransferFunctions(gc) {
  const colorTransferFunction = gc.registerResource(
    vtkColorTransferFunction.newInstance()
  );
  colorTransferFunction.addRGBPoint(0, 0, 0, 1);
  colorTransferFunction.addRGBPoint(255, 1, 0.5, 0);
  const piecewiseFunction = gc.registerResource(
    vtkPiecewiseFunction.newInstance()
  );
  piecewiseFunction.addPoint(0, 0.2);
  piecewiseFunction.addPoint(255, 1);
  return { colorTransferFunction, piecewiseFunction };
}

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  ['color', 'colorTransferFunction'],
  ['opacity', 'piecewiseFunction'],
])(
  'keeps drawing slices that share their %s function in two table layouts',
  async (_, shared) => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    const functions = createTransferFunctions(gc);
    const slices = [
      createSlice(gc, functions),
      createSlice(gc, {
        ...createTransferFunctions(gc),
        [shared]: functions[shared],
      }),
    ];
    // The window caches one lookup texture per function, so with two table
    // layouts each slice releases the texture that the other one drew with.
    slices[1].getProperty().setIndependentComponents(true);
    slices[1].setPosition(size, 0, 0);
    slices.forEach((slice) => renderer.addActor(slice));
    renderer.resetCamera();
    const firstFrame = view.captureNextImage();
    renderWindow.render();

    const secondFrame = view.captureNextImage();
    renderWindow.render();
    expect(await secondFrame).toBe(await firstFrame);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'draws a changed width after a context wide release',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    const slice = createSlice(gc, createTransferFunctions(gc));
    renderer.addActor(slice);
    renderer.resetCamera();
    const wideFrame = view.captureNextImage();
    renderWindow.render();

    slice.getMapper().setWidth(size / 2);
    const narrowFrame = view.captureNextImage();
    renderWindow.render();
    expect(await narrowFrame).not.toBe(await wideFrame);

    const errors = [];
    macro.setLoggerFunction('error', (...args) => errors.push(args.join(' ')));
    onTestFinished(() => macro.setLoggerFunction('error', console.error));
    view.releaseGraphicsResources();
    slice.getMapper().setWidth(size);
    const restoredFrame = view.captureNextImage();
    renderWindow.render();
    expect(errors).toEqual([]);
    expect(await restoredFrame).toBe(await wideFrame);
  }
);
