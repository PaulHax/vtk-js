import { expect, it, vi } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/All';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPointGaussianMapper from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper';
import vtkPointSpriteMapper from 'vtk.js/Sources/Rendering/Core/PointSpriteMapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';
import vtkVolume from 'vtk.js/Sources/Rendering/Core/Volume';
import vtkVolumeMapper from 'vtk.js/Sources/Rendering/Core/VolumeMapper';
import {
  capture,
  compareAwayFromEdges,
  createPolyData,
  createWebGPUView,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUGaussianPageStorage, {
  packGaussianTuples,
} from 'vtk.js/Sources/Rendering/WebGPU/GaussianPageStorage';
import vtkWebGPUSourceOverTranslucentPass from 'vtk.js/Sources/Rendering/WebGPU/SourceOverTranslucentPass';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import testUtils, {
  countDifferingPixels,
  skipVolumesOnSoftware,
} from 'vtk.js/Sources/Testing/testUtils';
import { FieldAssociations } from 'vtk.js/Sources/Common/DataModel/DataSet/Constants';

// The canvas is not square and its height divided by 4 / 3 is not a whole
// number of pixels, so both axes and the rounding of the reduced size are
// exercised.
const WIDTH = 200;
const HEIGHT = 150;
// Every comparison is made on BLOCK x BLOCK pixel averages: geometry edges
// move by up to a canvas pixel and are softened by the linear resampling.
const BLOCK = 5;
const POISON = [1, 0, 1];

// One world unit is one canvas pixel, with the origin at the canvas center.
function lookDownZ(renderer) {
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(HEIGHT / 2);
  camera.setFocalPoint(0, 0, 0);
  camera.setPosition(0, 0, 100);
  camera.setClippingRange(1, 200);
}

// An unlit rectangle between two corners at height z.
function addRectangle(gc, renderer, [x0, y0], [x1, y1], z, color, opacity) {
  const source = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [x0, y0, z],
      point1: [x1, y0, z],
      point2: [x0, y1, z],
    })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.getProperty().setColor(...color);
  actor.getProperty().setOpacity(opacity ?? 1);
  renderer.addActor(actor);
  return actor;
}

// Red point sprites of `size` canvas pixels.
function addSprites(gc, renderer, points, size) {
  const polyData = createPolyData(
    gc,
    points.flatMap(([x, y]) => [x, y, 2]),
    points.flatMap(() => [255, 0, 0])
  );
  const mapper = gc.registerResource(vtkPointSpriteMapper.newInstance());
  mapper.setInputData(polyData);
  mapper.setColorModeToDirectScalars();
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setPointSize(size);
  renderer.addActor(actor);
  return actor;
}

// White Gaussian splats, [x, y, sigma, opacity] in canvas pixels.
function addGaussians(gc, renderer, view, splats) {
  const storage = gc.registerResource(
    vtkWebGPUGaussianPageStorage.newInstance({ pageTupleCount: splats.length })
  );
  storage.attachDevice(view.getDevice());
  const page = storage.allocatePage();
  storage.writeTuples(
    page,
    0,
    packGaussianTuples({
      count: splats.length,
      positions: splats.flatMap(([x, y]) => [x, y, 4]),
      scales: splats.flatMap(([, , sigma]) => [sigma, sigma, sigma]),
      opacities: splats.map(([, , , opacity]) => opacity),
    })
  );
  const mapper = gc.registerResource(
    vtkPointGaussianMapper.newInstance({
      emissive: false,
      anisotropic: true,
      boundScale: 3,
    })
  );
  mapper.setPreparedPointPages({
    storage,
    ranges: Uint32Array.of(page, 0, splats.length),
  });
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  renderer.addActor(actor);
  return actor;
}

async function createView(gc, renderWindow, initialValues) {
  const view = await createWebGPUView(gc, renderWindow, WIDTH);
  view.setSize(WIDTH, HEIGHT);
  const forwardPass = gc.registerResource(
    vtkWebGPUForwardPass.newInstance(initialValues)
  );
  view.setRenderPasses([forwardPass]);
  return { view, forwardPass };
}

// Opaque meshes touching the right and bottom edges, point sprites, and
// translucent Gaussians drawn source-over.
async function createMixedScene(gc) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(
    vtkRenderer.newInstance({ background: [0.1, 0.15, 0.35] })
  );
  renderWindow.addRenderer(renderer);
  const translucentPass = gc.registerResource(
    vtkWebGPUSourceOverTranslucentPass.newInstance()
  );
  const { view, forwardPass } = await createView(gc, renderWindow, {
    translucentPass,
  });
  lookDownZ(renderer);
  const corner = addRectangle(
    gc,
    renderer,
    [30, -90],
    [120, -20],
    0,
    [0.1, 0.8, 0.2]
  );
  const square = addRectangle(
    gc,
    renderer,
    [-90, 15],
    [-35, 65],
    0,
    [0.9, 0.6, 0.1]
  );
  addSprites(
    gc,
    renderer,
    [
      [-60, -40],
      [-20, 30],
      [10, -50],
      [70, 50],
      [96, -10],
    ],
    8
  );
  addGaussians(gc, renderer, view, [
    [-10, 0, 10, 0.8],
    [40, 30, 6, 0.6],
    [-70, -60, 14, 0.5],
    [90, -70, 8, 0.9],
  ]);
  return { renderWindow, renderer, view, forwardPass, corner, square };
}

// Renders a frame and returns what the canvas shows. A WebGPU canvas can be
// read only in the task that rendered it.
function show({ renderWindow, view }) {
  renderWindow.render();
  const canvas = view.getCanvas();
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const context = copy.getContext('2d');
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

// Leaves a full size frame of the poison colour in the attachments, so that
// a later reduced frame shows it wherever it reads texels outside
// the part it drew.
async function poison(scene, renderers = [scene.renderer]) {
  const backgrounds = renderers.map((renderer) => renderer.getBackground());
  const props = renderers.flatMap((renderer) => renderer.getViewProps());
  props.forEach((prop) => prop.setVisibility(false));
  renderers.forEach((renderer) => renderer.setBackground(...POISON));
  scene.forwardPass.setImageReductionFactor(1);
  show(scene);
  renderers.forEach((renderer, i) => renderer.setBackground(...backgrounds[i]));
  props.forEach((prop) => prop.setVisibility(true));
}

function blockAverages({ data, width, height }) {
  const columns = width / BLOCK;
  const rows = height / BLOCK;
  const averages = new Float64Array(columns * rows * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const block =
        (Math.floor(y / BLOCK) * columns + Math.floor(x / BLOCK)) * 3;
      for (let c = 0; c < 3; c++) {
        averages[block + c] += data[(y * width + x) * 4 + c] / (BLOCK * BLOCK);
      }
    }
  }
  return { averages, columns, rows };
}

// Differences of the block averages of two canvas images, in 8-bit levels:
// the largest and the mean over all blocks. A block a sharp edge crosses
// differs by up to about 50 levels from the softening of the resampling.
function compareBlocks(a, b) {
  const blocksA = blockAverages(a);
  const blocksB = blockAverages(b);
  const { columns, rows } = blocksA;
  let max = 0;
  let sum = 0;
  for (let i = 0; i < columns * rows * 3; i++) {
    const difference = Math.abs(blocksA.averages[i] - blocksB.averages[i]);
    max = Math.max(max, difference);
    sum += difference;
  }
  return { max, mean: sum / (columns * rows * 3) };
}

// The largest difference, in levels, over the pixels of the last two
// columns and rows where the full size picture is flat, one colour over
// the 7 x 7 pixels around them. Resampling leaves those unchanged; texels
// from outside the part a frame drew would not. Also returns how many
// pixels were compared.
function flatEdgeDifference(full, half) {
  const { data, width, height } = full;
  const at = (x, y, c) => data[(y * width + x) * 4 + c];
  const isFlat = (x, y) => {
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const u = Math.min(width - 1, Math.max(0, x + dx));
        const v = Math.min(height - 1, Math.max(0, y + dy));
        for (let c = 0; c < 3; c++) {
          if (at(u, v, c) !== at(x, y, c)) return false;
        }
      }
    }
    return true;
  };
  let max = 0;
  let pixels = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if ((x >= width - 2 || y >= height - 2) && isFlat(x, y)) {
        pixels++;
        for (let c = 0; c < 3; c++) {
          const i = (y * width + x) * 4 + c;
          max = Math.max(max, Math.abs(data[i] - half.data[i]));
        }
      }
    }
  }
  return { max, pixels };
}

// Pixels of the poison colour in the image.
function poisonPixels({ data }) {
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    count += data[i] > 200 && data[i + 1] < 60 && data[i + 2] > 200 ? 1 : 0;
  }
  return count;
}

const isSpriteRed = ({ data }, i) =>
  data[i] > 128 && data[i + 1] < 64 && data[i + 2] < 64;

function countRed(image) {
  let count = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    count += isSpriteRed(image, i) ? 1 : 0;
  }
  return count;
}

function report(name, value) {
  // Recorded with the test log so the tolerances can be checked against the
  // measured values.
  console.log(`image reduction ${name}: ${JSON.stringify(value)}`);
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a reduction factor of 1 draws the picture of a pass without one',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createMixedScene(gc);
      const before = show(scene);
      const screenshotBefore = await capture(scene);
      expect(scene.forwardPass.getImageReductionFactor()).toBe(1);
      expect(scene.forwardPass.setImageReductionFactor(1)).toBe(false);

      scene.forwardPass.setImageReductionFactor(2);
      show(scene);
      scene.forwardPass.setImageReductionFactor(1);
      const after = show(scene);
      const screenshotAfter = await capture(scene);

      expect(after.width).toBe(WIDTH);
      expect(Array.from(after.data)).toEqual(Array.from(before.data));
      expect(Array.from(screenshotAfter.data)).toEqual(
        Array.from(screenshotBefore.data)
      );
      expect(scene.forwardPass.getReducedImageSize()).toEqual([WIDTH, HEIGHT]);
    } finally {
      gc.releaseResources();
    }
  }
);

// The labels of the bind groups set in the last pass of a frame, the blit.
function blitBindGroups(scene) {
  const begin = vi.spyOn(GPUCommandEncoder.prototype, 'beginRenderPass');
  const bind = vi.spyOn(GPURenderPassEncoder.prototype, 'setBindGroup');
  try {
    show(scene);
    const blit = begin.mock.results.at(-1).value;
    return bind.mock.calls
      .filter((_, i) => bind.mock.contexts[i] === blit)
      .map(([, bindGroup]) => bindGroup.label);
  } finally {
    begin.mockRestore();
    bind.mockRestore();
  }
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'binds the uniforms of the renderer to the final blit only to magnify a reduced image',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createMixedScene(gc);
      expect(blitBindGroups(scene)).toEqual(['mapperBG']);
      scene.forwardPass.setImageReductionFactor(2);
      expect(blitBindGroups(scene)).toEqual(['mapperBG', 'rendererBG']);
      scene.forwardPass.setImageReductionFactor(1);
      expect(blitBindGroups(scene)).toEqual(['mapperBG']);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'clamps the reduction factor and rounds the reduced size up',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createMixedScene(gc);
      const { forwardPass, view } = scene;

      forwardPass.setImageReductionFactor(10);
      expect(forwardPass.getImageReductionFactor()).toBe(4);
      forwardPass.setImageReductionFactor(0.5);
      expect(forwardPass.getImageReductionFactor()).toBe(1);
      allowLogs('error', /must be a finite number/);
      expect(forwardPass.setImageReductionFactor(Number.NaN)).toBe(false);
      expect(forwardPass.getImageReductionFactor()).toBe(1);

      forwardPass.setImageReductionFactor(4 / 3);
      const shown = show(scene);
      // 150 / (4 / 3) = 112.5 rounds up to 113 rows.
      expect(forwardPass.getReducedImageSize()).toEqual([150, 113]);
      expect(forwardPass.getFullImageSize()).toEqual([WIDTH, HEIGHT]);
      // Pixels read back from a reduced frame are the full size canvas image.
      const pixels = await view.getPixelsAsync();
      expect([pixels.width, pixels.height]).toEqual([WIDTH, HEIGHT]);
      expect(Array.from(pixels.colorValues)).toEqual(Array.from(shown.data));
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'at a reduction factor of 2 meshes, sprites and Gaussians match the full size picture up to the edges',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createMixedScene(gc);
      const full = show(scene);

      await poison(scene);
      scene.forwardPass.setImageReductionFactor(2);
      const half = show(scene);

      expect([half.width, half.height]).toEqual([WIDTH, HEIGHT]);
      expect(poisonPixels(half)).toBe(0);
      const difference = compareBlocks(full, half);
      const edges = flatEdgeDifference(full, half);
      report('mixed scene factor 2 vs 1', { ...difference, edges });
      expect(difference.mean).toBeLessThan(2);
      expect(difference.max).toBeLessThan(64);
      // Background and the mesh touching the right and bottom edges.
      expect(edges.pixels).toBeGreaterThan(300);
      expect(edges.max).toBeLessThanOrEqual(1);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'matches solid colors across sample counts at half size',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await createMixedScene(resources);
      await poison(fixture);
      fixture.forwardPass.setImageReductionFactor(2);
      const singleSample = show(fixture);

      fixture.view.setMultiSample(4);
      fixture.forwardPass.setImageReductionFactor(1);
      const fullFrame = show(fixture);
      await poison(fixture);
      fixture.forwardPass.setImageReductionFactor(2);
      const gpuDevice = fixture.view.getDevice().getHandle();
      gpuDevice.pushErrorScope('validation');
      const multisampled = show(fixture);
      expect(await gpuDevice.popErrorScope()).toBeNull();

      expect([multisampled.width, multisampled.height]).toEqual([
        WIDTH,
        HEIGHT,
      ]);
      expect(poisonPixels(multisampled)).toBe(0);
      const interior = compareAwayFromEdges(singleSample, multisampled, 3);
      const reduction = compareBlocks(fullFrame, multisampled);
      const edges = flatEdgeDifference(fullFrame, multisampled);
      report('Half size, four samples vs one', interior);
      report('Four samples at half and full size', {
        ...reduction,
        edges,
      });
      expect(interior.pixels).toBeGreaterThan((WIDTH * HEIGHT) / 4);
      expect(interior.max).toBeLessThanOrEqual(1);
      expect(interior.differing).toBeGreaterThan(0);
      expect(reduction.mean).toBeLessThan(2);
      expect(reduction.max).toBeLessThan(64);
      expect(edges.pixels).toBeGreaterThan(300);
      expect(edges.max).toBeLessThanOrEqual(1);
      expect(fixture.forwardPass.getReducedImageSize()).toEqual([
        WIDTH / 2,
        HEIGHT / 2,
      ]);
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'point sprite sizes are canvas pixels at any reduction factor',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
      const renderer = gc.registerResource(vtkRenderer.newInstance());
      renderWindow.addRenderer(renderer);
      const { view, forwardPass } = await createView(gc, renderWindow);
      lookDownZ(renderer);
      const points = [
        [-60, -30],
        [-20, 40],
        [30, 10],
        [70, -40],
      ];
      addSprites(gc, renderer, points, 12);
      const scene = { renderWindow, view };

      const full = countRed(show(scene));
      expect(full).toBe(points.length * 12 * 12);
      forwardPass.setImageReductionFactor(2);
      const half = countRed(show(scene));
      report('sprite pixels at factors 1 and 2', [full, half]);
      expect(Math.abs(half - full)).toBeLessThan(0.15 * full);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a pick at a canvas position returns the same prop with and without image reduction',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createMixedScene(gc);
      const { renderer, view, forwardPass, corner, square } = scene;
      const selector = view.getSelector();
      selector.setFieldAssociation(FieldAssociations.FIELD_ASSOCIATION_POINTS);
      // Display coordinates count rows from the bottom; the square covers
      // world (-60, 40) and the corner mesh covers world (60, -40).
      const targets = [
        [WIDTH / 2 - 60, HEIGHT / 2 + 40, square],
        [WIDTH / 2 + 60, HEIGHT / 2 - 40, corner],
      ];
      const pick = async ([x, y]) => {
        const selection = await selector.selectAsync(renderer, x, y, x, y);
        return selection.map((node) => node.getProperties().prop);
      };

      show(scene);
      const atFull = [];
      for (const target of targets) {
        atFull.push(await pick(target));
      }
      forwardPass.setImageReductionFactor(2);
      const before = show(scene);
      const atHalf = [];
      for (const target of targets) {
        atHalf.push(await pick(target));
      }
      const after = show(scene);

      targets.forEach(([, , prop], i) => {
        expect(atFull[i]).toEqual([prop]);
        expect(atHalf[i]).toEqual([prop]);
      });
      // Picking leaves the reduced rendering as it was.
      expect(Array.from(after.data)).toEqual(Array.from(before.data));
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'changing the reduction factor between frames creates no texture and repeats its pictures',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createMixedScene(gc);
      const { forwardPass } = scene;
      show(scene);
      forwardPass.setImageReductionFactor(2);
      const first = show(scene);

      const device = scene.view.getDevice().getHandle();
      const createTexture = vi.spyOn(device, 'createTexture');
      try {
        const pictures = [];
        for (const factor of [4 / 3, 2, 1, 4, 2]) {
          forwardPass.setImageReductionFactor(factor);
          pictures.push(show(scene));
        }
        expect(createTexture).not.toHaveBeenCalled();
        expect(Array.from(pictures[1].data)).toEqual(Array.from(first.data));
        expect(Array.from(pictures[4].data)).toEqual(Array.from(first.data));
        expect(poisonPixels(pictures[3])).toBe(0);
        const quarter = compareBlocks(pictures[2], pictures[3]);
        report('mixed scene factor 4 vs 1', quarter);
        expect(quarter.mean).toBeLessThan(5);
        // A screenshot of a reduced frame is the image the canvas shows.
        const screenshot = await capture(scene);
        expect(Array.from(screenshot.data)).toEqual(Array.from(first.data));
      } finally {
        createTexture.mockRestore();
      }
    } finally {
      gc.releaseResources();
    }
  }
);

// A 16^3 volume whose scalars grow along x.
function addVolume(gc, renderer) {
  const image = gc.registerResource(
    vtkImageData.newInstance({
      spacing: [6, 6, 6],
      origin: [-45, -45, -45],
      extent: [0, 15, 0, 15, 0, 15],
    })
  );
  const values = new Uint8Array(16 * 16 * 16).map((_, i) => (i % 16) * 16);
  image
    .getPointData()
    .setScalars(vtkDataArray.newInstance({ values, numberOfComponents: 1 }));
  const mapper = gc.registerResource(vtkVolumeMapper.newInstance());
  mapper.setSampleDistance(1);
  mapper.setInputData(image);
  const volume = gc.registerResource(vtkVolume.newInstance());
  volume.setMapper(mapper);
  const color = vtkColorTransferFunction.newInstance();
  color.addRGBPoint(0, 0.2, 0.2, 1);
  color.addRGBPoint(255, 1, 1, 0.2);
  const opacity = vtkPiecewiseFunction.newInstance();
  opacity.addPoint(0, 0.0);
  opacity.addPoint(255, 0.02);
  volume.getProperty().setRGBTransferFunction(0, color);
  volume.getProperty().setScalarOpacity(0, opacity);
  renderer.addVolume(volume);
  return volume;
}

// Translucent geometry touches the boundary between views.
async function createSplitViewScene(resources) {
  const renderTarget = resources.registerResource(
    vtkRenderWindow.newInstance()
  );
  const left = resources.registerResource(
    vtkRenderer.newInstance({
      viewport: [0, 0, 0.5, 1],
      background: [0.2, 0.2, 0.2],
    })
  );
  const right = resources.registerResource(
    vtkRenderer.newInstance({
      viewport: [0.5, 0, 1, 1],
      background: [0.05, 0.1, 0.05],
    })
  );
  renderTarget.addRenderer(left);
  renderTarget.addRenderer(right);
  const { view: gpuView, forwardPass: forward } = await createView(
    resources,
    renderTarget
  );

  lookDownZ(left);
  lookDownZ(right);
  addRectangle(resources, left, [-60, -60], [20, 30], 0, [0.9, 0.2, 0.2]);
  addRectangle(resources, left, [-30, -20], [60, 70], 5, [0.2, 0.4, 1], 0.5);
  const sphere = resources.registerResource(
    vtkSphereSource.newInstance({
      center: [10, -20, 10],
      radius: 30,
      thetaResolution: 32,
      phiResolution: 32,
    })
  );
  const sphereMapper = resources.registerResource(vtkMapper.newInstance());
  sphereMapper.setInputConnection(sphere.getOutputPort());
  const ballActor = resources.registerResource(vtkActor.newInstance());
  ballActor.setMapper(sphereMapper);
  ballActor.getProperty().setOpacity(0.4);
  left.addActor(ballActor);
  addRectangle(resources, right, [-60, -100], [40, 0], 0, [0.9, 0.9, 0.9]);
  addRectangle(resources, right, [0, -20], [70, 40], 5, [1, 0.8, 0.1], 0.5);

  return {
    renderWindow: renderTarget,
    view: gpuView,
    forwardPass: forward,
    left,
    right,
  };
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'side by side renderers with order independent translucency match at a reduction factor of 2',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createSplitViewScene(gc);
      const { left, right, forwardPass: forward } = scene;
      const full = show(scene);
      await poison(scene, [left, right]);
      forward.setImageReductionFactor(2);
      const half = show(scene);

      expect(poisonPixels(half)).toBe(0);
      const difference = compareBlocks(full, half);
      const edges = flatEdgeDifference(full, half);
      report('two renderers factor 2 vs 1', { ...difference, edges });
      expect(difference.mean).toBeLessThan(2);
      expect(difference.max).toBeLessThan(64);
      expect(edges.pixels).toBeGreaterThan(300);
      expect(edges.max).toBeLessThanOrEqual(1);
      // The shared edge: each side of it keeps its own renderer's colours.
      const column = (image, x) =>
        Array.from({ length: HEIGHT }, (_, y) =>
          Array.from(
            image.data.subarray((y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 3)
          )
        );
      [WIDTH / 2 - 1, WIDTH / 2].forEach((x) => {
        const expected = column(full, x);
        column(half, x).forEach((rgb, y) => {
          if (
            expected[Math.max(0, y - 3)].join() ===
            expected[Math.min(HEIGHT - 1, y + 3)].join()
          ) {
            rgb.forEach((value, c) =>
              expect(Math.abs(value - expected[y][c])).toBeLessThanOrEqual(1)
            );
          }
        });
      });
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  [WIDTH, 4 / 3],
  [WIDTH, 2],
  [WIDTH, 3],
  // In single precision, the scale moves this edge past a texel center.
  [202, 4],
])(
  'renderers whose shared edges lie inside a texel keep their own colors at %i pixels and a factor of %f',
  async (width, factor) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
      const split = 101 / width;
      [
        [0, 0, split, 0.5],
        [split, 0, 1, 0.5],
        [0, 0.5, 1, 1],
      ].forEach((viewport, i) =>
        renderWindow.addRenderer(
          gc.registerResource(
            vtkRenderer.newInstance({
              viewport,
              background: [0, 1, 2].map((c) => Number(c === i)),
            })
          )
        )
      );
      const { view, forwardPass } = await createView(gc, renderWindow);
      view.setSize(width, HEIGHT);
      const scene = { renderWindow, view };
      const full = show(scene);
      forwardPass.setImageReductionFactor(factor);
      expect(Array.from(show(scene).data)).toEqual(Array.from(full.data));
    } finally {
      gc.releaseResources();
    }
  }
);

// Renderers in the given viewports, each filled with its own color, below
// transparent renderers in the overlay viewports.
async function createOverlaidViews(
  gc,
  width,
  viewports,
  overlayViewports = [[0, 0, 1, 1]]
) {
  const renderWindow = gc.registerResource(
    vtkRenderWindow.newInstance({ numberOfLayers: 2 })
  );
  viewports.forEach((viewport, i) =>
    renderWindow.addRenderer(
      gc.registerResource(
        vtkRenderer.newInstance({
          viewport,
          background: [0, 1, 2].map((c) => Number(c === i % 3)),
        })
      )
    )
  );
  const overlays = overlayViewports.map((viewport) => {
    const overlay = gc.registerResource(
      vtkRenderer.newInstance({ layer: 1, preserveColorBuffer: true, viewport })
    );
    renderWindow.addRenderer(overlay);
    return overlay;
  });
  const { view, forwardPass } = await createView(gc, renderWindow);
  view.setSize(width, HEIGHT);
  return { renderWindow, view, forwardPass, overlays };
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'an overlay beside a smaller renderer shows nothing of the frame before',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createOverlaidViews(gc, WIDTH, [[0.2, 0, 0.8, 1]]);
      const full = show(scene);
      scene.forwardPass.setImageReductionFactor(2);
      const reduced = show(scene);
      // Magnifying softens the two vertical edges of the smaller renderer.
      const flatPixels = ({ data }) =>
        Array.from(new Uint32Array(data.buffer)).filter((_, i) =>
          [40, 160].every((edge) => Math.abs((i % WIDTH) + 0.5 - edge) > 2)
        );
      expect(flatPixels(reduced)).toEqual(flatPixels(full));
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  [201, 2],
  [205, 2],
  [201, 3],
])(
  'an overlay across two renderers hides no gap between them at %i pixels and a factor of %f',
  async (width, factor) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createOverlaidViews(gc, width, [
        [0, 0, 0.5, 1],
        [0.5, 0, 1, 1],
      ]);
      show(scene);
      await poison(scene, scene.renderWindow.getRenderers().slice(0, 2));
      scene.forwardPass.setImageReductionFactor(factor);
      const reduced = show(scene);
      expect(poisonPixels(reduced)).toBe(0);
      // Red and green add up to one everywhere, also where they blend.
      const gaps = [];
      for (let i = 0; i < reduced.data.length; i += 4) {
        const [red, green, , alpha] = reduced.data.subarray(i, i + 4);
        if (alpha !== 255 || Math.abs(red + green - 255) > 1) {
          gaps.push(i / 4);
        }
      }
      expect(gaps).toEqual([]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  [2, 1],
  [3, 2],
])(
  'at a factor of %i an overlay leaves a view in front that covers %i pixels of the view below it',
  async (factor, covered) => {
    const gc = testUtils.createGarbageCollector();
    try {
      // The two views share no texel of the reduced image
      const width = 121;
      const back = [0, 0, 60 / width, 1];
      const front = [(60 - covered) / width, 0, 1, 1];
      const { forwardPass, ...scene } = await createOverlaidViews(
        gc,
        width,
        [back, front],
        [back]
      );
      const full = show(scene);
      forwardPass.setImageReductionFactor(factor);
      expect(countDifferingPixels(show(scene), full)).toBe(0);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  [2, 1],
  [4, 1],
  [2, 4],
  [4, 4],
])(
  'an empty overlay does not move the scene below it at a factor of %f with %i samples',
  async (factor, samples) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createMixedScene(gc);
      // Its edges lie inside a texel on both axes.
      const overlay = gc.registerResource(
        vtkRenderer.newInstance({
          layer: 1,
          preserveColorBuffer: true,
          viewport: [41 / WIDTH, 0.3, 141 / WIDTH, 0.8],
        })
      );
      scene.renderWindow.setNumberOfLayers(2);
      scene.renderWindow.addRenderer(overlay);
      scene.view.setMultiSample(samples);
      scene.forwardPass.setImageReductionFactor(factor);
      const withOverlay = show(scene);
      overlay.setDraw(false);
      expect(countDifferingPixels(withOverlay, show(scene))).toBe(0);
    } finally {
      gc.releaseResources();
    }
  }
);

// A clear pane to the left of the center.
function addGlass(gc, renderer) {
  const glass = addRectangle(gc, renderer, [-40, -50], [-10, 50], 0, [1, 1, 1]);
  glass.setForceTranslucent(true);
  const property = glass.getProperty();
  property.setLighting(true);
  property.setInterpolationToPBR();
  property.setMetallic(0);
  property.setRoughness(0);
  property.setTransmissionFactor(1);
}

// A blue splat to the right of the center that adds light to what is below it.
function addEmissiveSplat(gc, renderer) {
  const mapper = gc.registerResource(
    vtkPointGaussianMapper.newInstance({ emissive: true, scaleFactor: 15 })
  );
  mapper.setInputData(createPolyData(gc, [25, 0, 0], [0, 0, 128]));
  mapper.setColorModeToDirectScalars();
  const splats = gc.registerResource(vtkActor.newInstance());
  splats.setMapper(mapper);
  splats.getProperty().setLighting(false);
  renderer.addActor(splats);
}

const LEFT_HALF = [0, 0, 0.5, 1];
const RIGHT_HALF = [0.5, 0, 1, 1];

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  [2, 'one overlay', [[0, 0, 1, 1]], [255, 0, 128]],
  [3, 'one overlay', [[0, 0, 1, 1]], [255, 0, 128]],
  [2, 'side by side overlays', [LEFT_HALF, RIGHT_HALF], [0, 255, 128]],
  [3, 'side by side overlays', [LEFT_HALF, RIGHT_HALF], [0, 255, 128]],
])(
  'at a factor of %i glass and emissive splats of %s show the scene below',
  async (factor, _, viewports, splatColor) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { overlays, forwardPass, ...scene } = await createOverlaidViews(
        gc,
        WIDTH,
        viewports,
        viewports
      );
      overlays.forEach(lookDownZ);
      const last = overlays.length - 1;
      addGlass(gc, overlays[0]);
      addEmissiveSplat(gc, overlays[last]);

      const full = show(scene);
      const colorAt = ([left, , right], x) => {
        const center = ((left + right) / 2) * WIDTH;
        const i = ((HEIGHT / 2) * WIDTH + center + x) * 4;
        return Array.from(full.data.subarray(i, i + 3));
      };
      // The red view shows through the glass, and the splat adds blue
      expect(colorAt(viewports[0], -25)[0]).toBeGreaterThan(200);
      expect(colorAt(viewports[last], 25)).toEqual(splatColor);
      forwardPass.setImageReductionFactor(factor);
      const difference = compareBlocks(full, show(scene));
      report(`overlay factor ${factor} vs 1`, difference);
      expect(difference.max).toBeLessThan(5);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([2, 3])(
  'translucent actors of two overlays with one viewport blend once at a factor of %i',
  async (factor) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const inset = [0.25, 0.2, 0.75, 0.8];
      const { overlays, forwardPass, ...scene } = await createOverlaidViews(
        gc,
        WIDTH,
        [[0, 0, 1, 1]],
        [inset, inset]
      );
      // Each covers its whole viewport
      overlays.forEach((overlay, i) => {
        lookDownZ(overlay);
        const color = i ? [0, 0, 1] : [0, 1, 0];
        addRectangle(gc, overlay, [-90, -90], [90, 90], 0, color, 0.5);
      });
      const full = show(scene);
      forwardPass.setImageReductionFactor(factor);
      const difference = compareBlocks(full, show(scene));
      report(`two overlays factor ${factor} vs 1`, difference);
      expect(difference.max).toBeLessThanOrEqual(1);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([1, 4])(
  'a separator three pixels wide keeps its color at a factor of 3 with %i samples',
  async (samples) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const {
        overlays: [overlay],
        forwardPass,
        ...scene
      } = await createOverlaidViews(gc, WIDTH, [
        [0, 0, 101 / WIDTH, 1],
        [101 / WIDTH, 0, 104 / WIDTH, 1],
        [104 / WIDTH, 0, 1, 1],
      ]);
      scene.view.setMultiSample(samples);
      const full = show(scene);
      forwardPass.setImageReductionFactor(3);
      [true, false].forEach((isOverlaid) => {
        overlay.setDraw(isOverlaid);
        expect(Array.from(show(scene).data)).toEqual(Array.from(full.data));
      });
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'keeps both translucent views intact after MSAA upsampling',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const scene = await createSplitViewScene(resources);
      const { left, right, forwardPass: forward, view: gpuView } = scene;
      forward.setImageReductionFactor(2);
      const singleSample = show(scene);
      gpuView.setMultiSample(4);
      await poison(scene, [left, right]);
      forward.setImageReductionFactor(2);
      const gpuDevice = gpuView.getDevice().getHandle();
      gpuDevice.pushErrorScope('validation');
      const multisampled = show(scene);
      expect(await gpuDevice.popErrorScope()).toBeNull();

      expect(poisonPixels(multisampled)).toBe(0);
      const interior = compareAwayFromEdges(singleSample, multisampled, 3);
      report('Split view at half size, four samples vs one', interior);
      expect(interior.pixels).toBeGreaterThan((WIDTH * HEIGHT) / 4);
      expect(interior.max).toBeLessThanOrEqual(1);
      expect(interior.differing).toBeGreaterThan(0);
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a volume behind and in front of an opaque mesh matches at a reduction factor of 2',
  async (context) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
      const renderer = gc.registerResource(
        vtkRenderer.newInstance({ background: [0.05, 0.1, 0.05] })
      );
      renderWindow.addRenderer(renderer);
      const { view, forwardPass } = await createView(gc, renderWindow);
      skipVolumesOnSoftware(context, view);
      const interactor = gc.registerResource(
        vtkRenderWindowInteractor.newInstance()
      );
      interactor.setView(view);
      interactor.initialize();
      lookDownZ(renderer);
      // The mesh cuts the volume in half and reaches the bottom edge, so a
      // wrong opaque depth lookup shows as volume colour over the mesh.
      addRectangle(gc, renderer, [-30, -100], [70, 10], 0, [0.9, 0.9, 0.9]);
      addVolume(gc, renderer);

      const scene = { renderWindow, view, forwardPass, renderer };
      const full = show(scene);
      await poison(scene);
      forwardPass.setImageReductionFactor(2);
      const half = show(scene);

      expect(poisonPixels(half)).toBe(0);
      const difference = compareBlocks(full, half);
      const edges = flatEdgeDifference(full, half);
      report('volume factor 2 vs 1', { ...difference, edges });
      expect(difference.mean).toBeLessThan(3);
      expect(difference.max).toBeLessThan(64);
      expect(edges.max).toBeLessThanOrEqual(2);
    } finally {
      gc.releaseResources();
    }
  }
);
