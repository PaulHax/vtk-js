import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import macro from 'vtk.js/Sources/macros';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkPointSpriteMapper from 'vtk.js/Sources/Rendering/Core/PointSpriteMapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import {
  capture,
  createWebGPUView,
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkWebGPUEDLPass from 'vtk.js/Sources/Rendering/WebGPU/EDLPass';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUPointPageStorage, {
  packPointTuples,
} from 'vtk.js/Sources/Rendering/WebGPU/PointPageStorage';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const IMAGE_SIZE = 64;
const GRID_STEP = 0.1;

const CLEAR_RGB = [45, 96, 144];
const FAR_RGB = [112, 205, 123];
const NEAR_RGB = [208, 156, 198];

function pointGrid([x0, x1], [y0, y1], z, color) {
  const coordinates = [];
  const pointColors = [];
  const columnCount = Math.round((x1 - x0) / GRID_STEP);
  const rowCount = Math.round((y1 - y0) / GRID_STEP);
  for (let rowIndex = 0; rowIndex <= rowCount; rowIndex++) {
    for (let index = 0; index <= columnCount; index++) {
      coordinates.push(x0 + index * GRID_STEP, y0 + rowIndex * GRID_STEP, z);
      pointColors.push(...color);
    }
  }
  return {
    count: coordinates.length / 3,
    positions: coordinates,
    colors: pointColors,
  };
}

// The left half has a depth step. Both outer bands show the background.
async function buildScene(
  resources,
  { parallel: parallelProjection = false } = {}
) {
  const renderTarget = resources.registerResource(
    vtkRenderWindow.newInstance()
  );
  const sceneRenderer = resources.registerResource(
    vtkRenderer.newInstance({
      background: CLEAR_RGB.map((component) => component / 255),
    })
  );
  renderTarget.addRenderer(sceneRenderer);
  const gpuView = await createWebGPUView(resources, renderTarget, IMAGE_SIZE);
  const forward = resources.registerResource(
    vtkWebGPUForwardPass.newInstance()
  );
  gpuView.setRenderPasses([forward]);

  const activeCamera = sceneRenderer.getActiveCamera();
  activeCamera.setFocalPoint(0, 0, 0);
  activeCamera.setPosition(0, 0, 5);
  activeCamera.setClippingRange(1, 20);
  if (parallelProjection) {
    activeCamera.setParallelProjection(true);
    activeCamera.setParallelScale(1.6);
  }

  const surfaces = [
    pointGrid([-2.5, 2.5], [-1.2, 1.2], -1, FAR_RGB),
    pointGrid([-2.5, 0], [-0.5, 0.5], 1, NEAR_RGB),
  ];
  const pageStore = resources.registerResource(
    vtkWebGPUPointPageStorage.newInstance({
      pageTupleCount: Math.max(...surfaces.map(({ count }) => count)),
      pageCount: surfaces.length,
    })
  );
  pageStore.attachDevice(gpuView.getDevice());
  const pointPages = surfaces.map((surface) => {
    const pointPage = pageStore.allocatePage();
    pageStore.setPageOrigin(pointPage, [0, 0, 0]);
    pageStore.writeTuples(
      pointPage,
      0,
      packPointTuples({ ...surface, colorComponents: 3 })
    );
    return pointPage;
  });
  const pointMapper = resources.registerResource(
    vtkPointSpriteMapper.newInstance()
  );
  pointMapper.setPreparedPointPages({
    storage: pageStore,
    ranges: Uint32Array.from(
      surfaces.flatMap(({ count }, index) => [pointPages[index], 0, count])
    ),
    rangeAttributes: Float32Array.from(
      surfaces.flatMap(() => [1, 1.5 * GRID_STEP, 1])
    ),
  });
  const pointActor = resources.registerResource(vtkActor.newInstance());
  pointActor.setMapper(pointMapper);
  sceneRenderer.addActor(pointActor);

  const gpuDevice = gpuView.getDevice().getHandle();
  const render = async () => {
    gpuDevice.pushErrorScope('validation');
    const framePixels = await capture({
      view: gpuView,
      renderWindow: renderTarget,
    });
    expect(await gpuDevice.popErrorScope()).toBeNull();
    return framePixels;
  };
  return {
    renderWindow: renderTarget,
    renderer: sceneRenderer,
    view: gpuView,
    forwardPass: forward,
    render,
  };
}

async function captureErrors(fn) {
  const validationErrors = [];
  macro.setLoggerFunction('error', (...params) =>
    validationErrors.push(params.join(' '))
  );
  try {
    await fn();
  } finally {
    macro.setLoggerFunction('error', console.error);
  }
  return validationErrors;
}

const matchesRGB = (a, b, tolerance = 1) =>
  a.every((component, index) => Math.abs(component - b[index]) <= tolerance);
const brightness = ([r, g, b]) => r + g + b;

// Baseline colors identify the two planes and background.
function classifyPixels(framePixels) {
  const classes = [];
  for (let pixelY = 0; pixelY < framePixels.height; pixelY++) {
    for (let pixelX = 0; pixelX < framePixels.width; pixelX++) {
      const rgb = rgbaAt(framePixels, pixelX, pixelY).slice(0, 3);
      let fieldName = null;
      if (matchesRGB(rgb, CLEAR_RGB, 2)) fieldName = 'background';
      if (matchesRGB(rgb, FAR_RGB, 2)) fieldName = 'far';
      if (matchesRGB(rgb, NEAR_RGB, 2)) fieldName = 'near';
      classes.push(fieldName);
    }
  }
  return (x, y) =>
    x < 0 || y < 0 || x >= framePixels.width || y >= framePixels.height
      ? undefined
      : classes[y * framePixels.width + x];
}

function neighbors(x, y, separation) {
  const observed = [];
  for (let dy = -separation; dy <= separation; dy++) {
    for (let dx = -separation; dx <= separation; dx++) {
      if (dx || dy) observed.push([x + dx, y + dy]);
    }
  }
  return observed;
}

// Near pixels must retain their original color.
function checkShading(baseline, shaded, radius) {
  const surfaceAt = classifyPixels(baseline);
  const pageSizes = { interior: 0, background: 0, darkened: 0 };
  const edgeContrast = [];
  for (let y = 0; y < IMAGE_SIZE; y++) {
    for (let x = 0; x < IMAGE_SIZE; x++) {
      const initial = rgbaAt(baseline, x, y).slice(0, 3);
      const updated = rgbaAt(shaded, x, y).slice(0, 3);
      const fieldName = surfaceAt(x, y);
      if (fieldName === 'background') {
        expect(updated, `background mismatch at (${x}, ${y})`).toEqual(initial);
        pageSizes.background++;
      }
      const interior =
        fieldName &&
        neighbors(x, y, radius + 2).every(
          ([u, v]) =>
            surfaceAt(u, v) === fieldName || surfaceAt(u, v) === undefined
        );
      if (interior) {
        expect(
          matchesRGB(updated, initial),
          `interior mismatch at (${x}, ${y})`
        ).toBe(true);
        pageSizes.interior++;
      }
      if (brightness(updated) < brightness(initial) - 6) {
        pageSizes.darkened++;
        const nearby = neighbors(x, y, radius).some(
          ([u, v]) => surfaceAt(u, v) === 'near'
        );
        expect(nearby, `shading outside edge at (${x}, ${y})`).toBe(true);
      }
      if (
        fieldName === 'far' &&
        neighbors(x, y, 1).some(([u, v]) => surfaceAt(u, v) === 'near')
      ) {
        edgeContrast.push(brightness(initial) - brightness(updated));
      }
    }
  }
  expect(pageSizes.background).toBeGreaterThan(100);
  expect(pageSizes.interior).toBeGreaterThan(500);
  expect(pageSizes.darkened).toBeGreaterThan(20);
  return edgeContrast;
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['perspective', false],
  ['parallel', true],
])('darkens the farther plane at a %s edge', async (name, parallel) => {
  const gc = testUtils.createGarbageCollector();
  try {
    const scene = await buildScene(gc, { parallel });
    const baseline = await scene.render();

    const edlPass = gc.registerResource(vtkWebGPUEDLPass.newInstance());
    scene.forwardPass.setPostOpaquePasses(scene.renderer, [edlPass]);
    const shaded = await scene.render();
    const edgeContrast = checkShading(baseline, shaded, 1);
    expect(edgeContrast.length).toBeGreaterThan(40);
    edgeContrast.forEach((darkening) => expect(darkening).toBeGreaterThan(30));
    const surfaceAt = classifyPixels(baseline);
    for (let y = 0; y < IMAGE_SIZE; y++) {
      for (let x = 0; x < IMAGE_SIZE; x++) {
        if (surfaceAt(x, y) === 'near') {
          const before = rgbaAt(baseline, x, y).slice(0, 3);
          expect(matchesRGB(rgbaAt(shaded, x, y).slice(0, 3), before)).toBe(
            true
          );
        }
      }
    }

    edlPass.setStrength(0);
    expect((await scene.render()).data).toEqual(baseline.data);

    edlPass.setStrength(1);
    scene.forwardPass.setPostOpaquePasses(scene.renderer, []);
    expect((await scene.render()).data).toEqual(baseline.data);
  } finally {
    gc.releaseResources();
  }
});

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'keeps interiors unchanged at half size',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await buildScene(resources);
      fixture.forwardPass.setImageReductionFactor(2);
      const referenceFrame = await fixture.render();

      const lighting = resources.registerResource(
        vtkWebGPUEDLPass.newInstance()
      );
      fixture.forwardPass.setPostOpaquePasses(fixture.renderer, [lighting]);
      const shaded = await fixture.render();
      // Upsampling blends two adjacent footprints, each two pixels wide.

      checkShading(referenceFrame, shaded, 4);

      lighting.releaseGraphicsResources();
      expect((await fixture.render()).data).toEqual(shaded.data);

      lighting.setStrength(0);
      expect((await fixture.render()).data).toEqual(referenceFrame.data);
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'increases contrast with radius, strength and sample count',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await buildScene(resources);
      const referenceFrame = await fixture.render();
      const lighting = resources.registerResource(
        vtkWebGPUEDLPass.newInstance()
      );
      fixture.forwardPass.setPostOpaquePasses(fixture.renderer, [lighting]);
      const shade = async () => {
        const framePixels = await fixture.render();
        let total = 0;
        for (let index = 0; index < framePixels.data.length; index += 4) {
          total +=
            brightness(referenceFrame.data.subarray(index, index + 3)) -
            brightness(framePixels.data.subarray(index, index + 3));
        }
        return total;
      };
      const referenceImage = await shade();
      lighting.setNeighbourCount(4);
      const four = await shade();
      lighting.setNeighbourCount(8);
      lighting.setRadius(3);
      const wider = await shade();
      lighting.setRadius(1);
      lighting.setStrength(0.05);
      const weaker = await shade();
      expect(four).toBeGreaterThan(0);
      expect(four).toBeLessThan(referenceImage);
      expect(wider).toBeGreaterThan(referenceImage);
      expect(weaker).toBeGreaterThan(0);
      expect(weaker).toBeLessThan(referenceImage);
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'shades a parallel view the same from any distance',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const scene = await buildScene(resources, { parallel: true });
      const lighting = resources.registerResource(
        vtkWebGPUEDLPass.newInstance({ strength: 0.2 })
      );
      scene.forwardPass.setPostOpaquePasses(scene.renderer, [lighting]);
      // The planes slope away from the camera.
      const shadeFrom = (distance) => {
        const camera = scene.renderer.getActiveCamera();
        camera.setPosition(0.36 * distance, -0.48 * distance, 0.8 * distance);
        camera.setClippingRange(distance - 4, distance + 4);
        return scene.render();
      };
      const near = await shadeFrom(5);
      const far = await shadeFrom(50000);
      const differing = near.data.filter(
        (value, index) => Math.abs(value - far.data[index]) > 2
      );
      expect(differing.length).toBe(0);
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'uses the camera of each renderer that shares the pass',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const scene = await buildScene(resources);
      const [left] = scene.renderWindow.getRenderers();
      const right = resources.registerResource(vtkRenderer.newInstance());
      right.addActor(left.getActors()[0]);
      right.getActiveCamera().setParallelProjection(true);
      right.getActiveCamera().setParallelScale(1.6);
      right.getActiveCamera().setPosition(0, 0, 40);
      right.getActiveCamera().setClippingRange(30, 50);
      left.setViewport(0, 0, 0.5, 1);
      right.setViewport(0.5, 0, 1, 1);
      scene.renderWindow.addRenderer(right);
      const lighting = resources.registerResource(
        vtkWebGPUEDLPass.newInstance({ strength: 0.2 })
      );
      const renderers = [left, right];
      renderers.forEach((renderer) =>
        scene.forwardPass.setPostOpaquePasses(renderer, [lighting])
      );
      const half = ({ data }, index) =>
        data.filter(
          (value, i) =>
            Math.floor((i / 4) % IMAGE_SIZE) >= IMAGE_SIZE / 2 === (index === 1)
        );

      const together = await scene.render();
      for (const [index, other] of [right, left].entries()) {
        other.setDraw(false);
        const alone = await scene.render();
        other.setDraw(true);
        expect(half(together, index)).toEqual(half(alone, index));
      }
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'skips MSAA without repeated errors',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await buildScene(resources);
      fixture.view.setMultiSample(4);
      const referenceFrame = await fixture.render();
      const lighting = resources.registerResource(
        vtkWebGPUEDLPass.newInstance()
      );
      fixture.forwardPass.setPostOpaquePasses(fixture.renderer, [lighting]);
      const errors = await captureErrors(async () => {
        expect((await fixture.render()).data).toEqual(referenceFrame.data);
        expect((await fixture.render()).data).toEqual(referenceFrame.data);
      });
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/EDL requires single-sample depth. Got 4/);
    } finally {
      resources.releaseResources();
    }
  }
);

it('keeps the last valid sample count', async () => {
  const lighting = vtkWebGPUEDLPass.newInstance({ neighbourCount: 4 });
  expect(lighting.getStrength()).toBe(1);
  expect(lighting.getRadius()).toBe(1);
  expect(lighting.getNeighbourCount()).toBe(4);
  const errors = await captureErrors(() =>
    expect(lighting.setNeighbourCount(6)).toBe(false)
  );
  expect(errors).toHaveLength(1);
  expect(lighting.getNeighbourCount()).toBe(4);
  expect(lighting.setNeighbourCount(8)).toBe(true);
  lighting.delete();
});
