import { expect, it, vi } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/All';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import vtkVolume from 'vtk.js/Sources/Rendering/Core/Volume';
import vtkVolumeMapper from 'vtk.js/Sources/Rendering/Core/VolumeMapper';
import { createWebGPUView } from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUSourceOverTranslucentPass from 'vtk.js/Sources/Rendering/WebGPU/SourceOverTranslucentPass';
import testUtils, {
  skipVolumesOnSoftware,
} from 'vtk.js/Sources/Testing/testUtils';

const WIDTH = 120;
const HEIGHT = 90;
const TRANSPARENT = [0, 0, 0, 0];
// The size of the readback buffer, whose rows are a multiple of 256 bytes
const BUFFER_SIZE = {
  colorBufferWidth: 128,
  colorBufferSizeInBytes: 512 * HEIGHT,
};

async function createScene(gc, { translucentPass, multiSample = 1 } = {}) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const view = await createWebGPUView(gc, renderWindow, WIDTH);
  view.setSize(WIDTH, HEIGHT);
  view.setMultiSample(multiSample);
  const forwardPass = gc.registerResource(
    vtkWebGPUForwardPass.newInstance(
      translucentPass
        ? { translucentPass: gc.registerResource(translucentPass) }
        : {}
    )
  );
  let frames = 0;
  const counter = {
    traverse: () => {
      frames += 1;
    },
  };
  view.setRenderPasses([counter, forwardPass]);
  return { renderWindow, view, forwardPass, getFrameCount: () => frames };
}

function addRenderer(gc, { renderWindow }, viewport, background, layer = 0) {
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderer.setViewport(...viewport);
  renderer.setBackground(...background);
  renderer.setLayer(layer);
  renderWindow.addRenderer(renderer);
  // One world unit is one canvas pixel, with the origin at the viewport
  // center.
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(((viewport[3] - viewport[1]) * HEIGHT) / 2);
  camera.setFocalPoint(0, 0, 0);
  camera.setPosition(0, 0, 100);
  camera.setClippingRange(1, 200);
  return renderer;
}

// An unlit square of the given half size around the viewport center.
function addSquare(gc, renderer, half, z, color, opacity = 1) {
  const source = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-half, -half, z],
      point1: [half, -half, z],
      point2: [-half, half, z],
    })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.getProperty().setColor(...color);
  actor.getProperty().setOpacity(opacity);
  renderer.addActor(actor);
  return actor;
}

// A 16^3 volume whose scalars grow along x, centered on the origin.
function addVolume(gc, renderer) {
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(16, 16, 16);
  image.setSpacing(4, 4, 4);
  image.setOrigin(-30, -30, -30);
  const values = new Float32Array(16 * 16 * 16).map((_, i) => i % 16);
  image
    .getPointData()
    .setScalars(vtkDataArray.newInstance({ values, numberOfComponents: 1 }));
  const mapper = gc.registerResource(vtkVolumeMapper.newInstance());
  mapper.setInputData(image);
  mapper.setSampleDistance(1);
  const volume = gc.registerResource(vtkVolume.newInstance());
  volume.setMapper(mapper);
  const color = gc.registerResource(vtkColorTransferFunction.newInstance());
  color.addRGBPoint(0, 0, 0, 1);
  color.addRGBPoint(15, 1, 1, 0);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(0, 0.2);
  opacity.addPoint(15, 0.8);
  volume.getProperty().setRGBTransferFunction(0, color);
  volume.getProperty().setScalarOpacity(0, opacity);
  renderer.addVolume(volume);
  return volume;
}

// What the canvas shows after the last render. A WebGPU canvas can be read
// only in the task that rendered it.
function readCanvas({ view }) {
  const canvas = view.getCanvas();
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const context = copy.getContext('2d');
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

// Renders a frame and returns the canvas image.
function show(scene) {
  scene.renderWindow.render();
  return readCanvas(scene);
}

// RGBA at canvas pixel coordinates, rows counted from the top.
function rgbaAt({ data, width }, x, y) {
  const i = (y * width + x) * 4;
  return Array.from(data.subarray(i, i + 4));
}

const bytes = (color) => [...color.map((c) => Math.round(c * 255)), 255];

function expectRgbaNear(actual, expected, tolerance = 1) {
  actual.forEach((value, c) =>
    expect(
      Math.abs(value - expected[c]),
      `${actual} vs ${expected}`
    ).toBeLessThanOrEqual(tolerance)
  );
}

// Resolves in a later task, after the page was painted: the canvas has given
// up the texture of the last frame.
const nextPaint = () =>
  new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve));
  });

// The number of frames that a call renders.
async function countFrames({ getFrameCount }, call) {
  const before = getFrameCount();
  await call();
  return getFrameCount() - before;
}

// The canvas image of a frame, the pixels read back after it and a
// screenshot of the next frame of the same scene.
async function presentedImages(scene) {
  const shown = show(scene);
  const pixels = await scene.view.getPixelsAsync();
  const screenshot = scene.view.captureNextImage();
  scene.renderWindow.render();
  const captured = await testUtils.getImageDataFromURI(await screenshot);
  return { shown, pixels, captured };
}

function expectCapturesMatchCanvas({ shown, pixels, captured }) {
  expect([pixels.width, pixels.height]).toEqual([WIDTH, HEIGHT]);
  expect(pixels).toMatchObject(BUFFER_SIZE);
  expect([captured.width, captured.height]).toEqual([WIDTH, HEIGHT]);
  expect(Array.from(pixels.colorValues)).toEqual(Array.from(shown.data));
  expect(Array.from(captured.data)).toEqual(Array.from(shown.data));
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a frame starts from a cleared canvas, so a second render in the same task leaves nothing of the first outside its viewport',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const renderer = addRenderer(gc, scene, [0, 0, 1, 1], [1, 0, 0]);
      addSquare(gc, renderer, 10, 0, [0, 1, 0]);
      const first = show(scene);
      expect(rgbaAt(first, 2, 2)).toEqual([255, 0, 0, 255]);

      renderer.setViewport(0.25, 0.25, 0.75, 0.75);
      renderer.setBackground(0, 0, 1);
      renderer.getActiveCamera().setParallelScale(HEIGHT / 4);
      // The same task: the canvas texture is the one the first render drew.
      const second = show(scene);
      [
        [2, 2],
        [WIDTH - 3, 2],
        [2, HEIGHT - 3],
        [WIDTH - 3, HEIGHT - 3],
        [WIDTH / 2, 5],
      ].forEach(([x, y]) => expect(rgbaAt(second, x, y)).toEqual(TRANSPARENT));
      expect(rgbaAt(second, 34, 50)).toEqual([0, 0, 255, 255]);
      expect(rgbaAt(second, WIDTH / 2, HEIGHT / 2)).toEqual([0, 255, 0, 255]);

      const pixels = await scene.view.getPixelsAsync();
      expect(Array.from(pixels.colorValues)).toEqual(Array.from(second.data));
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a renderer that preserves the color buffer draws on an earlier render of the same task',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const renderer = addRenderer(gc, scene, [0, 0, 1, 1], [1, 0, 0]);
      const square = addSquare(gc, renderer, 10, 0, [0, 1, 0]);
      expect(rgbaAt(show(scene), 2, 2)).toEqual([255, 0, 0, 255]);

      renderer.setPreserveColorBuffer(true);
      square.setPosition(30, 0, 0);
      const second = show(scene);
      expect(rgbaAt(second, 2, 2)).toEqual([255, 0, 0, 255]);
      expect(rgbaAt(second, WIDTH / 2, HEIGHT / 2)).toEqual([0, 255, 0, 255]);
      expect(rgbaAt(second, WIDTH / 2 + 30, HEIGHT / 2)).toEqual([
        0, 255, 0, 255,
      ]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'pixels and screenshots read the canvas in the task of the frame, and frames keep no copy of it',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const copy = vi.spyOn(GPUCommandEncoder.prototype, 'copyTextureToTexture');
    try {
      const scene = await createScene(gc);
      const { renderWindow, view } = scene;
      const renderer = addRenderer(gc, scene, [0, 0, 1, 1], [1, 0, 0]);
      addSquare(gc, renderer, 10, 0, [0, 1, 0]);

      const shown = show(scene);
      // A selection builds the scene for passes of its own.
      const selection = view.createSelector().selectAsync(renderer, 0, 0, 1, 1);
      let pixels;
      const framesForPixels = await countFrames(scene, async () => {
        pixels = await view.getPixelsAsync();
      });
      expect(framesForPixels).toBe(0);
      expect(Array.from(pixels.colorValues)).toEqual(Array.from(shown.data));
      await selection;

      const framesForScreenshot = await countFrames(scene, () => {
        const screenshot = view.captureNextImage();
        renderWindow.render();
        return screenshot;
      });
      expect(framesForScreenshot).toBe(1);

      view.setSize(WIDTH + 8, HEIGHT);
      show(scene);
      expect(copy).not.toHaveBeenCalled();
    } finally {
      copy.mockRestore();
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'pixels read in a later task are those of one more frame, which the canvas shows',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const { view } = scene;
      const renderer = addRenderer(gc, scene, [0, 0, 1, 1], [1, 0, 0]);
      addSquare(gc, renderer, 10, 0, [0, 1, 0]);

      const shown = show(scene);
      await nextPaint();
      let reads;
      let canvas;
      const frames = await countFrames(scene, async () => {
        const pending = [view.getPixelsAsync(), view.getPixelsAsync()];
        canvas = readCanvas(scene);
        reads = await Promise.all(pending);
      });
      expect(frames).toBe(1);
      expect(Array.from(canvas.data)).toEqual(Array.from(shown.data));
      reads.forEach(({ colorValues }) =>
        expect(Array.from(colorValues)).toEqual(Array.from(shown.data))
      );

      // The scene and the size changed after the last frame. The new renderer
      // has no camera yet.
      await nextPaint();
      const added = gc.registerResource(
        vtkRenderer.newInstance({ background: [0, 0, 1] })
      );
      added.setViewport(0.5, 0, 1, 1);
      addSquare(gc, added, 10, 0, [1, 1, 1]);
      scene.renderWindow.addRenderer(added);
      view.setSize(WIDTH + 8, HEIGHT + 4);
      const { width, height, colorValues } = await view.getPixelsAsync();
      expect([width, height]).toEqual([WIDTH + 8, HEIGHT + 4]);
      const changed = { data: colorValues, width };
      expect(rgbaAt(changed, 2, 2)).toEqual([255, 0, 0, 255]);
      expect(rgbaAt(changed, width - 3, 2)).toEqual([0, 0, 255, 255]);
      expect(rgbaAt(changed, width * 0.75, height / 2)[1]).toBeGreaterThan(0);
      expect(Array.from(colorValues)).toEqual(Array.from(show(scene).data));
    } finally {
      gc.releaseResources();
    }
  }
);

// With more than one sample, the canvas joins the renderers.
it.skipIf(!__VTK_TEST_WEBGPU__).for([
  [1, 0],
  [4, 1],
])(
  'pixels of a first forward pass need one more frame only if its texture lacks the image, at %i samples',
  async ([multiSample, framesForSeveral]) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc, { multiSample });
      const { renderWindow, view, forwardPass } = scene;
      view.setRenderPasses([...view.getRenderPasses()].reverse());
      renderWindow.setNumberOfLayers(2);
      const left = addRenderer(gc, scene, [0, 0, 0.5, 1], [1, 0, 0]);
      addSquare(gc, left, 10, 0, [0, 1, 0]);

      const readLater = async () => {
        const shown = show(scene);
        await nextPaint();
        let pixels;
        const frames = await countFrames(scene, async () => {
          pixels = await view.getPixelsAsync();
        });
        expect([pixels.width, pixels.height]).toEqual([WIDTH, HEIGHT]);
        expect(Array.from(pixels.colorValues)).toEqual(Array.from(shown.data));
        return { frames, shown };
      };
      expect((await readLater()).frames).toBe(0);

      addRenderer(gc, scene, [0.5, 0, 1, 1], [0, 0, 1]);
      const overlay = addRenderer(gc, scene, [0, 0, 1, 1], [0, 0, 0], 1);
      addSquare(gc, overlay, 5, 0, [1, 1, 0]);
      const { frames, shown } = await readLater();
      expect(frames).toBe(framesForSeveral);
      expect(rgbaAt(shown, WIDTH / 4, HEIGHT / 2)).toEqual([0, 255, 0, 255]);
      expect(rgbaAt(shown, WIDTH / 2, HEIGHT / 2)).toEqual([255, 255, 0, 255]);
      expect(rgbaAt(shown, WIDTH - 3, 2)).toEqual([0, 0, 255, 255]);

      forwardPass.setImageReductionFactor(2);
      expect((await readLater()).frames).toBe(1);
      forwardPass.setImageReductionFactor(1);
      expect((await readLater()).frames).toBe(framesForSeveral);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'pixels of a view whose last frame drew nothing are transparent and leave the canvas alone',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const acquire = vi.spyOn(GPUCanvasContext.prototype, 'getCurrentTexture');
    try {
      const scene = await createScene(gc);
      const { view } = scene;
      const renderer = addRenderer(gc, scene, [0, 0, 1, 1], [1, 0, 0]);
      const expectEmpty = async () => {
        acquire.mockClear();
        let pixels;
        const frames = await countFrames(scene, async () => {
          pixels = await view.getPixelsAsync();
        });
        expect(frames).toBe(0);
        expect(acquire).not.toHaveBeenCalled();
        expect([pixels.width, pixels.height]).toEqual([WIDTH, HEIGHT]);
        expect(pixels).toMatchObject(BUFFER_SIZE);
        expect(pixels.colorValues.length).toBe(WIDTH * HEIGHT * 4);
        expect(pixels.colorValues.every((value) => value === 0)).toBe(true);
      };
      await expectEmpty();

      show(scene);
      renderer.setDraw(false);
      scene.renderWindow.render();
      await expectEmpty();
      await nextPaint();
      await expectEmpty();

      renderer.setDraw(true);
      show(scene);
      view.releaseGraphicsResources();
      await expectEmpty();
    } finally {
      acquire.mockRestore();
      gc.releaseResources();
    }
  }
);

// Left and right renderers that leave a strip of the canvas uncovered, and a
// smaller renderer on layer 1 over both. The left renderer has translucent
// geometry.
async function createCompositeScene(gc, options) {
  const scene = await createScene(gc, options);
  scene.renderWindow.setNumberOfLayers(2);
  const left = addRenderer(gc, scene, [0, 0, 0.5, 1], [0.6, 0.1, 0.1]);
  addSquare(gc, left, 12, 0, [1, 1, 1]);
  addSquare(gc, left, 20, 5, [0, 0, 1], 0.5);
  const right = addRenderer(gc, scene, [0.5, 0, 1, 0.8], [0.1, 0.6, 0.1]);
  addSquare(gc, right, 10, 0, [1, 1, 0]);
  const overlay = addRenderer(gc, scene, [0.4, 0.3, 0.6, 0.5], [0, 0, 0], 1);
  addSquare(gc, overlay, 4, 0, [1, 0, 1]);
  return { ...scene, left, right, overlay };
}

[
  ['the default translucent pass', () => undefined],
  [
    'the source-over translucent pass',
    () => vtkWebGPUSourceOverTranslucentPass.newInstance(),
  ],
].forEach(([passName, createPass]) => {
  [1, 2].forEach((factor) => {
    it.skipIf(!__VTK_TEST_WEBGPU__)(
      `captures return the composited canvas of every renderer, viewport and layer, with ${passName} at a reduction factor of ${factor}`,
      async () => {
        const gc = testUtils.createGarbageCollector();
        try {
          const scene = await createCompositeScene(gc, {
            translucentPass: createPass(),
          });
          scene.forwardPass.setImageReductionFactor(factor);
          const images = await presentedImages(scene);
          expectCapturesMatchCanvas(images);

          const { shown } = images;
          // Outside every viewport: the cleared canvas.
          expect(rgbaAt(shown, 100, 3)).toEqual(TRANSPARENT);
          // Each renderer's own background and geometry.
          expectRgbaNear(rgbaAt(shown, 3, 45), bytes([0.6, 0.1, 0.1]));
          expectRgbaNear(rgbaAt(shown, 117, 80), bytes([0.1, 0.6, 0.1]));
          expectRgbaNear(rgbaAt(shown, 90, 54), bytes([1, 1, 0]));
          // The translucent square over the opaque one, under the overlay.
          expectRgbaNear(rgbaAt(shown, 30, 45), bytes([0.5, 0.5, 1]), 2);
          // The overlay draws over the renderers below it, and its
          // transparent background keeps their pixels.
          expectRgbaNear(rgbaAt(shown, 60, 54), bytes([1, 0, 1]));
          expectRgbaNear(rgbaAt(shown, 53, 47), bytes([0.6, 0.1, 0.1]));
        } finally {
          gc.releaseResources();
        }
      }
    );
  });
});

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a renderer that stops drawing leaves captures as it leaves the canvas',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      addRenderer(gc, scene, [0, 0, 0.5, 1], [1, 0, 0]);
      const right = addRenderer(gc, scene, [0.5, 0, 1, 1], [0, 1, 0]);
      const before = await presentedImages(scene);
      expectCapturesMatchCanvas(before);
      expect(rgbaAt(before.shown, 90, 45)).toEqual([0, 255, 0, 255]);

      right.setDraw(false);
      const after = await presentedImages(scene);
      expectCapturesMatchCanvas(after);
      expect(rgbaAt(after.shown, 90, 45)).toEqual(TRANSPARENT);
      expect(rgbaAt(after.shown, 30, 45)).toEqual([255, 0, 0, 255]);
    } finally {
      gc.releaseResources();
    }
  }
);

[1, 4].forEach((multiSample) => {
  it.skipIf(!__VTK_TEST_WEBGPU__)(
    `a capture of one renderer covering the canvas equals the canvas, at ${multiSample} samples`,
    async () => {
      const gc = testUtils.createGarbageCollector();
      try {
        const scene = await createScene(gc, { multiSample });
        const renderer = addRenderer(gc, scene, [0, 0, 1, 1], [0.2, 0.3, 0.4]);
        addSquare(gc, renderer, 30, 0, [0.9, 0.5, 0.1]);
        addSquare(gc, renderer, 20, 5, [0.1, 0.2, 0.9], 0.4);
        expectCapturesMatchCanvas(await presentedImages(scene));
      } finally {
        gc.releaseResources();
      }
    }
  );
});

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a capture of a volume renderer beside a mesh renderer equals the canvas',
  async (context) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      skipVolumesOnSoftware(context, scene.view);
      const interactor = gc.registerResource(
        vtkRenderWindowInteractor.newInstance()
      );
      interactor.setView(scene.view);
      interactor.initialize();
      const volumes = addRenderer(gc, scene, [0, 0, 0.6, 1], [0.05, 0.1, 0.05]);
      addSquare(gc, volumes, 15, 0, [0.9, 0.9, 0.9]);
      addVolume(gc, volumes);
      const meshes = addRenderer(gc, scene, [0.6, 0, 1, 0.7], [0.3, 0.1, 0.3]);
      addSquare(gc, meshes, 8, 0, [0, 1, 1]);
      for (const factor of [1, 2]) {
        scene.forwardPass.setImageReductionFactor(factor);
        // eslint-disable-next-line no-await-in-loop
        const images = await presentedImages(scene);
        // The volume ray cast jitters, so the screenshot of the next frame
        // is not compared; the pixels of the same frame are.
        expect(Array.from(images.pixels.colorValues)).toEqual(
          Array.from(images.shown.data)
        );
        expect(rgbaAt(images.shown, 100, 5)).toEqual(TRANSPARENT);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

[
  ['on a higher layer', 1, [0.9, 0.9, 0.9], [0.2, 0.4, 0.6]],
  ['later on the same layer', 0, [0.9, 0.9, 0.9], [0.9, 0.9, 0.9]],
].forEach(([placement, layer, background, inside]) => {
  [1, 2].forEach((factor) => {
    it.skipIf(!__VTK_TEST_WEBGPU__)(
      `a layer 0 renderer covering the canvas colours the bars around a smaller renderer ${placement}, at a reduction factor of ${factor}`,
      async () => {
        const gc = testUtils.createGarbageCollector();
        try {
          const scene = await createScene(gc);
          scene.renderWindow.setNumberOfLayers(2);
          addRenderer(gc, scene, [0, 0, 1, 1], [0.2, 0.4, 0.6]);
          const letterboxed = addRenderer(
            gc,
            scene,
            [0.2, 0, 0.8, 1],
            background,
            layer
          );
          addSquare(gc, letterboxed, 20, 0, [1, 0.5, 0]);
          scene.forwardPass.setImageReductionFactor(factor);
          const images = await presentedImages(scene);
          expectCapturesMatchCanvas(images);

          const { shown } = images;
          [
            [2, 2],
            [10, 80],
            [117, 2],
            [110, 80],
          ].forEach(([x, y]) =>
            expectRgbaNear(rgbaAt(shown, x, y), bytes([0.2, 0.4, 0.6]))
          );
          // The letterboxed picture: its square, and around it either its
          // own background or, when it is on a layer above and so does not
          // clear, the background of the renderer below.
          expectRgbaNear(rgbaAt(shown, 60, 45), bytes([1, 0.5, 0]));
          expectRgbaNear(rgbaAt(shown, 30, 10), bytes(inside));
        } finally {
          gc.releaseResources();
        }
      }
    );
  });
});
