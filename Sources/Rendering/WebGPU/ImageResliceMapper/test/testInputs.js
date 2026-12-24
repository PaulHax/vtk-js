import { it, expect } from 'vitest';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';

const DIMENSIONS = [16, 12, 8];

// An image with a ramp along each axis. Its voxels keep their positions
// wherever its extent starts.
function createImage(gc, step, extentStart) {
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setSpacing([0.5, 1.5, 2]);
  image.setExtent(
    extentStart.flatMap((start, i) => [start, start + DIMENSIONS[i] - 1])
  );
  image.setOrigin(extentStart.map((start, i) => -start * [0.5, 1.5, 2][i]));
  const [width, height, depth] = DIMENSIONS;
  image.getPointData().setScalars(
    vtkDataArray.newInstance({
      values: Uint8Array.from(
        { length: width * height * depth },
        (_, i) =>
          step *
          ((i % width) +
            (Math.floor(i / width) % height) +
            2 * Math.floor(i / (width * height)))
      ),
    })
  );
  return image;
}

// Draws a slice through all images, each with its own constant opacity.
async function drawSlice(createImages, opacities = []) {
  const gc = testUtils.createGarbageCollector();
  const mapper = gc.registerResource(vtkImageResliceMapper.newInstance());
  createImages(gc).forEach((image) => mapper.addInputData(image));
  mapper.setSlicePlane(
    gc.registerResource(
      vtkPlane.newInstance({ origin: [3.75, 8.25, 7], normal: [0.6, 0, 0.8] })
    )
  );
  const slice = gc.registerResource(vtkImageSlice.newInstance());
  slice.setMapper(mapper);
  opacities.forEach((value, input) => {
    const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
    opacity.addPoint(0, value);
    slice.getProperty(input).setPiecewiseFunction(0, opacity);
  });
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  renderer.addActor(slice);
  renderer.resetCamera();
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc));
  view.setSize(100, 100);
  renderWindow.addView(view);
  const captured = view.captureNextImage();
  renderWindow.render();
  const picture = await testUtils.getImageDataFromURI(await captured);
  gc.releaseResources();
  return picture;
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'reslices an image in place wherever its extent starts',
  async () => {
    const drawTwo = (start1, start2) =>
      drawSlice((gc) => [
        createImage(gc, 3, start1),
        createImage(gc, 5, start2),
      ]);
    const expected = await drawTwo([0, 0, 0], [0, 0, 0]);
    expect(new Set(new Uint32Array(expected.data.buffer)).size).toBeGreaterThan(
      20
    );

    const first = await drawTwo([9, -7, 3], [0, 0, 0]);
    expect(countDifferingPixels(first, expected)).toBe(0);
    const second = await drawTwo([0, 0, 0], [-4, 12, 1]);
    expect(countDifferingPixels(second, expected)).toBe(0);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'draws an input without a color function in gray, alone or with others',
  async () => {
    const start = [0, 0, 0];
    const expected = await drawSlice((gc) => [createImage(gc, 3, start)]);
    const withInvisible = await drawSlice(
      (gc) => [createImage(gc, 3, start), createImage(gc, 5, start)],
      [1, 0]
    );
    expect(countDifferingPixels(withInvisible, expected)).toBe(0);
  }
);
