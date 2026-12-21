import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPointSpriteMapper from 'vtk.js/Sources/Rendering/Core/PointSpriteMapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import {
  capture,
  compareAwayFromEdges,
  countLitPixels,
  createWebGPUView,
  lookDownZ,
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUPointPageStorage, {
  packPointTuples,
} from 'vtk.js/Sources/Rendering/WebGPU/PointPageStorage';
import vtkWebGPUSourceOverTranslucentPass from 'vtk.js/Sources/Rendering/WebGPU/SourceOverTranslucentPass';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const IMAGE_SIZE = 96;
const POINTS_PER_NODE = 24;
const TUPLES_PER_PAGE = 32;
const RED = [255, 0, 0];
const GREEN = [0, 255, 0];
const BLUE = [0, 0, 255];

const NODE_COUNT = Array.from({ length: 6 }, (_, node) => {
  const startPoint = [
    ((node % 3) - 1) * 0.75,
    (Math.floor(node / 3) - 0.5) * 0.75,
    0,
  ];
  const coordinates = [];
  const pointColors = [];
  for (let index = 0; index < POINTS_PER_NODE; index++) {
    coordinates.push(
      ((index % 6) - 2.5) / 16,
      (Math.floor(index / 6) - 1.5) / 16,
      (node * POINTS_PER_NODE + index) / 256 - 0.25
    );
    pointColors.push(
      (40 + node * 37 + index * 5) % 256,
      (200 + node * 53 + index * 11) % 256,
      (90 + node * 71 + index * 3) % 256
    );
  }
  return { origin: startPoint, positions: coordinates, colors: pointColors };
});

async function buildScene(
  resources,
  { translucentPass: translucent, background, size = IMAGE_SIZE } = {}
) {
  const renderTarget = resources.registerResource(
    vtkRenderWindow.newInstance()
  );
  const sceneRenderer = resources.registerResource(
    vtkRenderer.newInstance({ background: background ?? [0, 0, 0] })
  );
  renderTarget.addRenderer(sceneRenderer);
  const view = await createWebGPUView(resources, renderTarget, size);
  if (translucent) {
    resources.registerResource(translucent);
    view.setRenderPasses([
      resources.registerResource(
        vtkWebGPUForwardPass.newInstance({ translucentPass: translucent })
      ),
    ]);
  }
  const activeCamera = sceneRenderer.getActiveCamera();
  activeCamera.setFocalPoint(0, 0, 0);
  activeCamera.setPosition(0, 0, 5);
  activeCamera.setClippingRange(0.5, 50);
  return {
    renderWindow: renderTarget,
    renderer: sceneRenderer,
    view,
    camera: activeCamera,
  };
}

async function captureSamples(fixture, samples) {
  fixture.view.setMultiSample(samples);
  const gpuDevice = fixture.view.getDevice().getHandle();
  gpuDevice.pushErrorScope('validation');
  const framePixels = await capture(fixture);
  expect(await gpuDevice.popErrorScope()).toBeNull();
  return framePixels;
}

async function capturePair(scene) {
  const singleSample = await captureSamples(scene, 1);
  const msaa = await captureSamples(scene, 4);
  return { singleSample, msaa };
}

function makePagedActor(resources, sceneRenderer, config = {}) {
  const pointMapper = resources.registerResource(
    vtkPointSpriteMapper.newInstance(config)
  );
  const pointActor = resources.registerResource(vtkActor.newInstance());
  pointActor.setMapper(pointMapper);
  sceneRenderer.addActor(pointActor);
  return pointMapper;
}

// Each range gives the node, count, pixel diameter and world diameter.
function uploadNodePages(resources, fixture, pointNodes, config = {}) {
  const pageStore = resources.registerResource(
    vtkWebGPUPointPageStorage.newInstance({
      pageTupleCount: TUPLES_PER_PAGE,
      pageCount: NODE_COUNT.length,
    })
  );
  pageStore.attachDevice(fixture.view.getDevice());
  const pointPages = NODE_COUNT.map(
    ({ origin: startPoint, positions: coordinates, colors: pointColors }) => {
      const pointPage = pageStore.allocatePage();
      pageStore.setPageOrigin(pointPage, startPoint);
      pageStore.writeTuples(
        pointPage,
        0,
        packPointTuples({
          count: POINTS_PER_NODE,
          positions: coordinates,
          colors: pointColors,
          colorComponents: 3,
        })
      );
      return pointPage;
    }
  );
  const pointMapper = makePagedActor(resources, fixture.renderer, config);
  pointMapper.setPreparedPointPages({
    storage: pageStore,
    ranges: Uint32Array.from(
      pointNodes.flatMap(([node, total]) => [pointPages[node], 0, total])
    ),
    rangeAttributes: Float32Array.from(
      pointNodes.flatMap(([, , pointSize, worldSize]) => [
        pointSize,
        worldSize,
        1,
      ])
    ),
  });
  return pointMapper;
}

const SCREEN_DIAMETERS = [
  [0, POINTS_PER_NODE, 2, 0],
  [1, 17, 3, 0],
  [2, POINTS_PER_NODE, 4, 0],
  [3, 9, 5, 0],
  [4, POINTS_PER_NODE, 6, 0],
  [5, POINTS_PER_NODE, 7, 0],
];
const WORLD_DIAMETERS = [
  [0, POINTS_PER_NODE, 1, 1 / 16],
  [1, POINTS_PER_NODE, 1, 3 / 32],
  [2, 20, 4, 1 / 32],
  [3, POINTS_PER_NODE, 1, 1 / 8],
  [4, POINTS_PER_NODE, 2, 5 / 32],
  [5, 12, 1, 3 / 16],
];

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['square pixel-sized', SCREEN_DIAMETERS, false],
  ['round pixel-sized', SCREEN_DIAMETERS, true],
  ['square world-sized', WORLD_DIAMETERS, false],
  ['round world-sized', WORLD_DIAMETERS, true],
])(
  'keeps opaque %s centers unchanged under 4x MSAA',
  async (fieldName, pointNodes, disk) => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await buildScene(resources);
      const pointMapper = uploadNodePages(resources, fixture, pointNodes, {
        circle: disk,
      });
      expect(pointMapper.getIsOpaque()).toBe(true);
      const { singleSample, msaa } = await capturePair(fixture);
      const interiors = compareAwayFromEdges(singleSample, msaa, 1);
      const lit = countLitPixels(singleSample);
      expect(lit).toBeGreaterThan(300);
      expect(interiors.pixels).toBeGreaterThan((IMAGE_SIZE * IMAGE_SIZE) / 2);
      expect(interiors.max).toBe(0);
      expect(Math.abs(countLitPixels(msaa) - lit)).toBeLessThan(0.25 * lit);
    } finally {
      resources.releaseResources();
    }
  }
);

// A rasterization tie may shift a point by one pixel without changing RGB.
function expectSamePoints(singleSample, msaa) {
  const { width, height } = singleSample;
  const rgb = (image, x, y) => rgbaAt(image, x, y).slice(0, 3).join();
  const lit = countLitPixels(singleSample);
  expect(countLitPixels(msaa)).toBe(lit);
  let moved = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = rgb(msaa, x, y);
      if (color !== '0,0,0' && rgb(singleSample, x, y) !== color) {
        moved++;
        let found = false;
        for (
          let v = Math.max(0, y - 1);
          v <= Math.min(height - 1, y + 1);
          v++
        ) {
          for (
            let u = Math.max(0, x - 1);
            u <= Math.min(width - 1, x + 1);
            u++
          ) {
            found ||= rgb(singleSample, u, v) === color;
          }
        }
        expect(found, `missing ${color} near (${x}, ${y})`).toBe(true);
      }
    }
  }
  expect(moved).toBeLessThan(0.1 * lit);
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'keeps one-pixel points intact under 4x MSAA',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await buildScene(resources);
      uploadNodePages(
        resources,
        fixture,
        NODE_COUNT.map((_, node) => [node, POINTS_PER_NODE, 1, 0])
      );
      const { singleSample, msaa } = await capturePair(fixture);
      expect(countLitPixels(singleSample)).toBe(
        NODE_COUNT.length * POINTS_PER_NODE
      );
      expectSamePoints(singleSample, msaa);

      const forward = resources.registerResource(
        vtkWebGPUForwardPass.newInstance({ imageReductionFactor: 2 })
      );
      fixture.view.setRenderPasses([forward]);
      const reduced = await capturePair(fixture);
      expect(countLitPixels(reduced.singleSample)).toBeGreaterThan(0);
      // A split point loses rgbEnergy intensity even after upsampling.

      const rgbEnergy = ({ data }) =>
        data.reduce(
          (sum, sample, index) => sum + (index % 4 < 3 ? sample * sample : 0),
          0
        );
      expect(
        rgbEnergy(reduced.msaa) / rgbEnergy(reduced.singleSample)
      ).toBeCloseTo(1, 1);
    } finally {
      resources.releaseResources();
    }
  }
);

function colorCounts(image) {
  const pageSizes = {};
  for (let y = 36; y < 60; y++) {
    for (let x = 36; x < 60; x++) {
      const keyName = rgbaAt(image, x, y).slice(0, 3).join(',');
      pageSizes[keyName] = (pageSizes[keyName] ?? 0) + 1;
    }
  }
  return pageSizes;
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'keeps the fade pattern independent of sample count',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await buildScene(resources);
      const pageStore = resources.registerResource(
        vtkWebGPUPointPageStorage.newInstance({
          pageTupleCount: 4,
          pageCount: 2,
        })
      );
      pageStore.attachDevice(fixture.view.getDevice());
      const red = pageStore.allocatePage();
      const blue = pageStore.allocatePage();
      const position = (pointPage, z, rgb) =>
        pageStore.writeTuples(
          pointPage,
          0,
          packPointTuples({
            count: 1,
            positions: [0, 0, z],
            colors: rgb,
            colorComponents: 3,
          })
        );
      position(red, 0, RED);
      position(blue, 0, BLUE);
      const pointMapper = makePagedActor(resources, fixture.renderer);
      const show = (...rowCount) =>
        pointMapper.setPreparedPointPages({
          storage: pageStore,
          ranges: Uint32Array.from(
            rowCount.flatMap(([pointPage]) => [pointPage, 0, 1])
          ),
          rangeAttributes: Float32Array.from(
            rowCount.flatMap(([, fade]) => [32, 0, fade])
          ),
        });
      const expectColors = async (expected) => {
        const { singleSample, msaa } = await capturePair(fixture);
        expect(colorCounts(singleSample)).toEqual(expected);
        expect(colorCounts(msaa)).toEqual(expected);
        expect(compareAwayFromEdges(singleSample, msaa, 1).max).toBe(0);
      };

      show([red, 0.5]);
      await expectColors({ '255,0,0': 288, '0,0,0': 288 });

      // Together the two fades must cover every pixel once.
      show([red, 0.25], [blue, -0.75]);
      await expectColors({ '255,0,0': 144, '0,0,255': 432 });

      position(blue, -0.5, BLUE);
      show([red, 0.5], [blue, 1]);
      await expectColors({ '255,0,0': 288, '0,0,255': 288 });
    } finally {
      resources.releaseResources();
    }
  }
);

const ALPHA_VIEW_SIZE = 64;
const ALPHA_DIAMETER = 8;
const OPACITIES = [0, 128, 255];
const RGB_TOLERANCE = 2;
const alphaPixel = (x) => ((x + 1) * ALPHA_VIEW_SIZE) / 2;

const PASSES = [
  ['order-independent', () => null],
  ['source-over', () => vtkWebGPUSourceOverTranslucentPass.newInstance()],
];

it.skipIf(!__VTK_TEST_WEBGPU__).each(
  PASSES.flatMap(([fieldName, renderPass]) => [
    [fieldName, false, renderPass],
    [fieldName, true, renderPass],
  ])
)(
  'matches blended centers with 4x MSAA using %s (circle %s)',
  async (passName, disk, renderPass) => {
    const resources = testUtils.createGarbageCollector();
    try {
      const {
        renderWindow,
        renderer: sceneRenderer,
        view,
      } = await buildScene(resources, {
        background: BLUE.map((channel) => channel / 255),
        size: ALPHA_VIEW_SIZE,
        translucentPass: renderPass(),
      });
      lookDownZ(sceneRenderer, 1);
      const pageStore = resources.registerResource(
        vtkWebGPUPointPageStorage.newInstance({
          pageTupleCount: 8,
          pageCount: 1,
        })
      );
      pageStore.attachDevice(view.getDevice());
      const pointPage = pageStore.allocatePage();
      pageStore.setPageOrigin(pointPage, [0, 0, 0]);
      // One row blends over blue, the other over red.
      const vertices = [0.5, -0.5].flatMap((y) =>
        OPACITIES.map((alpha, index) => [
          (index - 1) * 0.5,
          y,
          0.5,
          ...GREEN,
          alpha,
        ])
      );
      pageStore.writeTuples(
        pointPage,
        0,
        packPointTuples({
          count: vertices.length,
          positions: vertices.flatMap((p) => p.slice(0, 3)),
          colors: vertices.flatMap((p) => p.slice(3)),
          colorComponents: 4,
        })
      );
      const pointMapper = makePagedActor(resources, sceneRenderer, {
        circle: disk,
      });
      pointMapper.setPreparedPointPages({
        storage: pageStore,
        ranges: Uint32Array.of(pointPage, 0, vertices.length),
        rangeAttributes: Float32Array.of(ALPHA_DIAMETER, 0, 1),
        alphaMode: 'blend',
      });
      const surface = resources.registerResource(
        vtkPlaneSource.newInstance({
          origin: [-1, -1, 0],
          point1: [1, -1, 0],
          point2: [-1, 0, 0],
        })
      );
      const surfaceMapper = resources.registerResource(vtkMapper.newInstance());
      surfaceMapper.setInputConnection(surface.getOutputPort());
      const surfaceActor = resources.registerResource(vtkActor.newInstance());
      surfaceActor.setMapper(surfaceMapper);
      surfaceActor.getProperty().setColor(1, 0, 0);
      surfaceActor.getProperty().setLighting(false);
      sceneRenderer.addActor(surfaceActor);
      expect(pointMapper.getIsOpaque()).toBe(false);

      const { singleSample, msaa } = await capturePair({ renderWindow, view });
      const interiors = compareAwayFromEdges(singleSample, msaa, 1);
      expect(interiors.pixels).toBeGreaterThan(
        (ALPHA_VIEW_SIZE * ALPHA_VIEW_SIZE) / 2
      );
      expect(interiors.max).toBeLessThanOrEqual(RGB_TOLERANCE);
      [0.5, -0.5].forEach((y) =>
        OPACITIES.forEach((alpha, index) => {
          const pixelX = alphaPixel((index - 1) * 0.5);
          const expected = rgbaAt(singleSample, pixelX, alphaPixel(y)).slice(
            0,
            3
          );
          const actual = rgbaAt(msaa, pixelX, alphaPixel(y)).slice(0, 3);
          expect(
            actual.every(
              (c, itemIndex) =>
                Math.abs(c - expected[itemIndex]) <= RGB_TOLERANCE
            ),
            `alpha ${alpha} at row ${y}: expected ${expected}, received ${actual}`
          ).toBe(true);
        })
      );
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'antialiases disc edges while occluding rear geometry',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await buildScene(resources);
      const pageStore = resources.registerResource(
        vtkWebGPUPointPageStorage.newInstance({
          pageTupleCount: 1,
          pageCount: 1,
        })
      );
      pageStore.attachDevice(fixture.view.getDevice());
      const pointPage = pageStore.allocatePage();
      pageStore.writeTuples(
        pointPage,
        0,
        packPointTuples({
          count: 1,
          positions: [0, 0, 0],
          colors: RED,
          colorComponents: 3,
        })
      );
      const pointMapper = makePagedActor(resources, fixture.renderer, {
        circle: true,
      });
      pointMapper.setPreparedPointPages({
        storage: pageStore,
        ranges: Uint32Array.of(pointPage, 0, 1),
        rangeAttributes: Float32Array.of(40, 0, 1),
      });
      // The rear plane must fail the depth test inside the disc.
      const surface = resources.registerResource(
        vtkPlaneSource.newInstance({
          origin: [0, -2, -0.5],
          point1: [2, -2, -0.5],
          point2: [0, 2, -0.5],
        })
      );
      const surfaceMapper = resources.registerResource(vtkMapper.newInstance());
      surfaceMapper.setInputConnection(surface.getOutputPort());
      const surfaceActor = resources.registerResource(vtkActor.newInstance());
      surfaceActor.setMapper(surfaceMapper);
      surfaceActor.getProperty().setColor(0, 1, 0);
      surfaceActor.getProperty().setLighting(false);
      fixture.renderer.addActor(surfaceActor);
      expect(pointMapper.getIsOpaque()).toBe(true);

      const partlyRed = ([r, g, b]) => r > 10 && r < 245 && g < 10 && b < 10;
      const redOverGreen = ([r, g, b]) =>
        r > 10 && r < 245 && g > 10 && g < 245 && b < 10;
      const { singleSample, msaa } = await capturePair(fixture);
      expect(countLitPixels(singleSample, partlyRed)).toBe(0);
      expect(countLitPixels(singleSample, redOverGreen)).toBe(0);
      expect(countLitPixels(msaa, partlyRed)).toBeGreaterThan(20);
      expect(countLitPixels(msaa, redOverGreen)).toBeGreaterThan(20);
      // On the black side, every pixel shows how many of the four sample
      // positions of WebGPU lie inside the disc.
      const middle = IMAGE_SIZE / 2;
      const samplePositions = [
        [0.375, 0.125],
        [0.875, 0.375],
        [0.125, 0.625],
        [0.625, 0.875],
      ];
      for (let y = 0; y < IMAGE_SIZE; y++) {
        for (let x = 0; x < middle; x++) {
          const inside = samplePositions.filter(
            ([u, v]) => Math.hypot(x + u - middle, y + v - middle) < 20
          );
          const red = msaa.data[(y * IMAGE_SIZE + x) * 4];
          expect(
            Math.abs(red - (inside.length / 4) * 255),
            `coverage at (${x}, ${y})`
          ).toBeLessThanOrEqual(1);
        }
      }
      const interiors = compareAwayFromEdges(singleSample, msaa, 1);
      expect(interiors.pixels).toBeGreaterThan((IMAGE_SIZE * IMAGE_SIZE) / 2);
      expect(interiors.max).toBe(0);
      expect(
        rgbaAt(msaa, IMAGE_SIZE / 2 + 10, IMAGE_SIZE / 2).slice(0, 3)
      ).toEqual(RED);

      expect(Array.from((await captureSamples(fixture, 1)).data)).toEqual(
        Array.from(singleSample.data)
      );
    } finally {
      resources.releaseResources();
    }
  }
);
