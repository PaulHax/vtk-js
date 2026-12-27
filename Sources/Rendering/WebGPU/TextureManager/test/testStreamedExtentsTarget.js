import { it, expect, vi } from 'vitest';

import testUtils, { pixelAt } from 'vtk.js/Sources/Testing/testUtils';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkImageMapper from 'vtk.js/Sources/Rendering/Core/ImageMapper';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import vtkVolume from 'vtk.js/Sources/Rendering/Core/Volume';
import vtkVolumeMapper from 'vtk.js/Sources/Rendering/Core/VolumeMapper';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';

const DIMS = 16;
const BLOCK_EXTENT = [4, 11, 4, 11, 0, 0];
const VIEW_SIZE = 128;

function createImage(gc, value, depth = 1) {
  const scalars = vtkDataArray.newInstance({
    name: 'Scalars',
    values: new Uint8Array(DIMS * DIMS * depth).fill(value),
    numberOfComponents: 1,
  });
  const imageData = gc.registerResource(vtkImageData.newInstance());
  imageData.setDimensions(DIMS, DIMS, depth);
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

function createWindow(gc, width) {
  const container = gc.registerDOMElement(document.createElement('div'));
  document.querySelector('body').appendChild(container);

  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(container);
  renderWindow.addView(view);
  view.setSize(width, VIEW_SIZE);

  const capture = async () => {
    const promise = view.captureNextImage();
    renderWindow.render();
    return testUtils.getImageDataFromURI(await promise);
  };
  return { capture, renderWindow, view };
}

function createActor(gc, mapper, imageData) {
  mapper.setInputData(imageData);
  const actor = gc.registerResource(vtkImageSlice.newInstance());
  actor.getProperty().setColorWindow(255);
  actor.getProperty().setColorLevel(127);
  actor.setMapper(gc.registerResource(mapper));
  return actor;
}

function createScene(gc, imageData, mapper = vtkImageMapper.newInstance()) {
  const { capture, renderWindow } = createWindow(gc, VIEW_SIZE);
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  renderer.setBackground(0, 0, 0);

  const actor = createActor(gc, mapper, imageData);
  renderer.addActor(actor);

  const center = (DIMS - 1) / 2;
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setFocalPoint(center, center, 0);
  camera.setPosition(center, center, -1);
  camera.setViewUp(0, -1, 0);
  camera.setParallelScale(DIMS / 2);
  camera.setClippingRange(0.01, 1000.01);
  return { actor, capture, mapper, renderer };
}

// Show each image as a volume in its own renderer, from left to right. The
// camera looks along x, so that each z slice is a stripe.
function createVolumeScene(gc, images) {
  const { capture, renderWindow, view } = createWindow(
    gc,
    images.length * VIEW_SIZE
  );
  const interactor = gc.registerResource(
    vtkRenderWindowInteractor.newInstance()
  );
  interactor.setView(view);
  interactor.enable();

  const volumes = images.map((imageData, index) => {
    const renderer = gc.registerResource(vtkRenderer.newInstance());
    renderer.setViewport(
      index / images.length,
      0,
      (index + 1) / images.length,
      1
    );
    renderWindow.addRenderer(renderer);

    const mapper = gc.registerResource(vtkVolumeMapper.newInstance());
    mapper.setInputData(imageData);
    mapper.setBlendModeToMaximumIntensity();
    const color = vtkColorTransferFunction.newInstance();
    color.addRGBPoint(0, 0, 0, 0);
    color.addRGBPoint(255, 1, 1, 1);
    const volume = gc.registerResource(vtkVolume.newInstance());
    volume.getProperty().setRGBTransferFunction(0, color);
    volume.getProperty().setInterpolationTypeToNearest();
    volume.setMapper(mapper);
    renderer.addVolume(volume);

    const center = (DIMS - 1) / 2;
    const camera = renderer.getActiveCamera();
    camera.setParallelProjection(true);
    camera.setFocalPoint(center, center, center);
    camera.setPosition(center - 2 * DIMS, center, center);
    camera.setViewUp(0, 1, 0);
    camera.setParallelScale(DIMS / 2);
    renderer.resetCameraClippingRange();
    return volume;
  });
  return { capture, view, volumes };
}

// Edit one slice in place and declare it as a streamed update of the volume
function streamSlice(volume, slice, value) {
  const scalars = volume.getMapper().getInputData().getPointData().getScalars();
  const sliceSize = DIMS * DIMS;
  scalars.getData().fill(value, slice * sliceSize, (slice + 1) * sliceSize);
  scalars.modified();
  volume
    .getProperty()
    .setUpdatedExtents([[0, DIMS - 1, 0, DIMS - 1, slice, slice]]);
}

function getSliceValues(imageData) {
  const values = imageData.getPointData().getScalars().getData();
  return Array.from({ length: DIMS }, (_, slice) => values[slice * DIMS ** 2]);
}

function expectVolumeSlices(image, rendererIndex, sliceValues) {
  const shown = sliceValues.map((_, slice) => {
    const x = (rendererIndex + (slice + 0.5) / DIMS) * VIEW_SIZE;
    return pixelAt(image, x, VIEW_SIZE / 2)[0];
  });
  expect(shown, `slices in renderer ${rendererIndex}`).toEqual(
    sliceValues.map((value) => expect.closeTo(value, -1))
  );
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

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU streamed extents do not reach another image with the earlier scalars of the image',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      // Two reslice mappers show one image.
      const createMapper = () =>
        vtkImageResliceMapper.newInstance({
          slicePlane: vtkPlane.newInstance({ normal: [0, 0, 1] }),
        });
      const image = createImage(gc, 30);
      const { actor, capture, renderer } = createScene(
        gc,
        image,
        createMapper()
      );
      const otherMapper = createMapper();
      renderer.addActor(createActor(gc, otherMapper, image));
      await capture();

      // One moves to an image with the same scalars, in front of the right half
      // of the first image, which gets new scalars as a streamed update.
      const scalars = image.getPointData().getScalars();
      const otherImage = createImage(gc, 0);
      otherImage.getPointData().setScalars(scalars);
      otherImage.setOrigin(DIMS / 2, 0, -0.5);
      otherMapper.getSlicePlane().setOrigin(0, 0, -0.5);
      otherMapper.setInputData(otherImage);
      const values = scalars.getData().slice();
      image
        .getPointData()
        .setScalars(vtkDataArray.newInstance({ name: 'Scalars', values }));
      writeBlock(image, 130);
      actor.getProperty().setUpdatedExtents([BLOCK_EXTENT]);

      // Both samples are in the block of their image.
      const streamed = await capture();
      expect(
        [48, 108].map((x) => pixelAt(streamed, x, VIEW_SIZE / 2)[0])
      ).toEqual([expect.closeTo(130, -1), expect.closeTo(30, -1)]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU streamed extents upload one slice when the renderers show different volumes',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const images = [createImage(gc, 20, DIMS), createImage(gc, 60, DIMS)];
      const { capture, view, volumes } = createVolumeScene(gc, images);
      await capture();

      streamSlice(volumes[0], 3, 200);
      // VTK.js objects are frozen, so watch the uploads on the GPU queue.
      const { queue } = view.getDevice().getHandle();
      const writeTexture = vi.spyOn(queue, 'writeTexture');
      const streamed = await capture();
      const uploadedSlices = writeTexture.mock.calls
        .filter(([destination]) => destination.texture.dimension === '3d')
        .map(([, , , size]) => size.depthOrArrayLayers);
      writeTexture.mockRestore();

      expectVolumeSlices(streamed, 0, getSliceValues(images[0]));
      expectVolumeSlices(streamed, 1, getSliceValues(images[1]));
      expect(uploadedSlices).toEqual([1]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['the same values array', (values) => values],
  ['a copy of the values', (values) => values.slice()],
  ['the changed slice alone', (values) => new Uint8Array(values.length)],
])(
  'Test WebGPU streams new data arrays with %s into one texture',
  async (name, getValues) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const imageData = createImage(gc, 20, DIMS);
      const sliceValues = getSliceValues(imageData);
      const { capture, view, volumes } = createVolumeScene(gc, [imageData]);
      await capture();

      const device = view.getDevice().getHandle();
      const createTexture = vi.spyOn(device, 'createTexture');
      const writeTexture = vi.spyOn(device.queue, 'writeTexture');
      const stream = async (slice, value) => {
        const pointData = imageData.getPointData();
        const values = getValues(pointData.getScalars().getData());
        pointData.setScalars(
          vtkDataArray.newInstance({ name: 'Scalars', values })
        );
        streamSlice(volumes[0], slice, value);
        sliceValues[slice] = value;
        expectVolumeSlices(await capture(), 0, sliceValues);
      };
      await stream(3, 200);
      await stream(9, 120);

      expect(
        createTexture.mock.calls.filter(([{ dimension }]) => dimension === '3d')
      ).toEqual([]);
      const uploadedSlices = writeTexture.mock.calls
        .filter(([destination]) => destination.texture.dimension === '3d')
        .map(([, , , size]) => size.depthOrArrayLayers);
      expect(uploadedSlices).toEqual([1, 1]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU volume shows all changes of the image that it takes from a hidden volume',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const images = [createImage(gc, 20, DIMS), createImage(gc, 60, DIMS)];
      const { capture, volumes } = createVolumeScene(gc, images);
      await capture();

      // The hidden volume does not upload its update. The other volume takes
      // the image and declares only the update that follows.
      volumes[1].setVisibility(false);
      streamSlice(volumes[1], 3, 200);
      volumes[0].getMapper().setInputData(images[1]);
      streamSlice(volumes[0], 9, 120);

      expectVolumeSlices(await capture(), 0, getSliceValues(images[1]));
    } finally {
      gc.releaseResources();
    }
  }
);
