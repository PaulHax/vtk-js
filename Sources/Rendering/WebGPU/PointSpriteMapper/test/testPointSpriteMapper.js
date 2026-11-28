import { expect, it } from 'vitest';
import { mat4 } from 'gl-matrix';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPointSpriteMapper from 'vtk.js/Sources/Rendering/Core/PointSpriteMapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import {
  capture,
  countLitPixels,
  createPolyData,
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 96;
const CENTER = SIZE / 2;

async function initializeWebGPU(view) {
  expect(navigator.gpu, 'the WebGPU job must expose WebGPU').toBeDefined();
  await new Promise((resolve) => {
    const ready = view.onInitialized(() => {
      ready.unsubscribe();
      resolve();
    });
    view.initialize();
  });
}

// Red points drawn by a vtkPointSpriteMapper in a WebGPU view, looking down
// -z at the origin.
async function createScene(gc, coordinates, options = {}) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  await initializeWebGPU(view);

  const count = coordinates.length / 3;
  const colors = Array.from({ length: count }, () => [255, 0, 0]).flat();
  const polyData = createPolyData(gc, coordinates, colors);
  const mapper = gc.registerResource(vtkPointSpriteMapper.newInstance(options));
  mapper.setInputData(polyData);
  mapper.setColorModeToDirectScalars();
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);

  const camera = renderer.getActiveCamera();
  camera.setFocalPoint(0, 0, 0);
  placeCamera(camera, 5);
  return { renderWindow, renderer, view, mapper, actor, camera, polyData };
}

function placeCamera(camera, distance) {
  camera.setPosition(0, 0, distance);
  camera.setClippingRange(0.5, 50);
}

// A green unlit square at height z covering the center of the view.
function addPlane(gc, renderer, z, halfWidth = 0.3) {
  const plane = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-halfWidth, -halfWidth, z],
      point1: [halfWidth, -halfWidth, z],
      point2: [-halfWidth, halfWidth, z],
    })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(plane.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setColor(0, 1, 0);
  actor.getProperty().setLighting(false);
  renderer.addActor(actor);
  return actor;
}

const isRed = ([r, g, b]) => r > 180 && g < 40 && b < 40;
const redPixels = ({ data }) => {
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    count += isRed(data.subarray(i, i + 3)) ? 1 : 0;
  }
  return count;
};

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU sprites draw the first maximumPointCount points',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      // A unit is about 36 px at distance 5 with a 30 degree view angle.
      const scene = await createScene(gc, [-0.5, 0, 0, 0, 0, 0, 0.5, 0, 0]);
      scene.actor.getProperty().setPointSize(6);
      const lit = (image) =>
        [-1, 0, 1].map((x) => isRed(rgbaAt(image, CENTER + x * 18, CENTER)));

      expect(lit(await capture(scene)), 'negative draws all').toEqual([
        true,
        true,
        true,
      ]);
      scene.mapper.setMaximumPointCount(2);
      expect(lit(await capture(scene))).toEqual([true, true, false]);
      scene.mapper.setMaximumPointCount(0);
      const none = await capture(scene);
      expect(countLitPixels(none), 'zero draws none').toBe(0);
      scene.mapper.setMaximumPointCount(10);
      expect(lit(await capture(scene)), 'a larger count is clamped').toEqual([
        true,
        true,
        true,
      ]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU sprites clip to a circle and scale by pointSizeScale',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc, [0, 0, 0]);
      scene.actor.getProperty().setPointSize(20);
      // Seven pixels along both axes is inside the 20 px square but outside
      // its inscribed circle.
      const corner = (image) => rgbaAt(image, CENTER + 7, CENTER + 7);

      const square = await capture(scene);
      expect(isRed(rgbaAt(square, CENTER, CENTER))).toBe(true);
      expect(isRed(corner(square))).toBe(true);
      const squareArea = redPixels(square);
      expect(squareArea).toBeGreaterThan(300);
      expect(squareArea).toBeLessThan(500);

      scene.mapper.setCircle(true);
      const round = await capture(scene);
      expect(isRed(rgbaAt(round, CENTER, CENTER))).toBe(true);
      expect(corner(round).slice(0, 3)).toEqual([0, 0, 0]);
      const roundArea = redPixels(round);
      expect(roundArea / squareArea).toBeGreaterThan(0.65);
      expect(roundArea / squareArea).toBeLessThan(0.9);

      scene.mapper.setCircle(false);
      scene.mapper.setPointSizeScale(2);
      const scaled = redPixels(await capture(scene));
      expect(scaled / squareArea).toBeGreaterThan(3.2);
      expect(scaled / squareArea).toBeLessThan(4.8);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU world-sized sprites shrink with distance and respect opaque depth',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc, [0, 0, 0], { worldSize: 1 });
      scene.actor.getProperty().setPointSize(1);

      // worldSize 1 at the default 30 degree view angle in a 96 px viewport:
      // about 36 px across at distance 5 and 18 px at distance 10.
      const near = redPixels(await capture(scene));
      placeCamera(scene.camera, 10);
      const far = redPixels(await capture(scene));
      expect(far).toBeGreaterThan(200);
      expect(near / far).toBeGreaterThan(3.2);
      expect(near / far).toBeLessThan(4.8);
      expect(Math.sqrt(near)).toBeGreaterThan(30);
      expect(Math.sqrt(near)).toBeLessThan(42);

      // A sub-pixel world size falls back to the scaled point size.
      scene.mapper.setWorldSize(0.001);
      scene.actor.getProperty().setPointSize(10);
      const floored = redPixels(await capture(scene));
      expect(floored).toBeGreaterThan(70);
      expect(floored).toBeLessThan(130);

      // An occluder in front hides the point; behind it, the point writes
      // depth and hides the occluder where they overlap.
      scene.mapper.setWorldSize(1);
      scene.actor.getProperty().setPointSize(1);
      const occluder = addPlane(gc, scene.renderer, 1, 0.2);
      const hidden = await capture(scene);
      expect(rgbaAt(hidden, CENTER, CENTER).slice(0, 3)).toEqual([0, 255, 0]);
      expect(isRed(rgbaAt(hidden, CENTER + 8, CENTER))).toBe(true);
      occluder.setPosition(0, 0, -2);
      const inFront = await capture(scene);
      expect(isRed(rgbaAt(inFront, CENTER, CENTER))).toBe(true);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU world-sized sprites follow parallel and explicit projections and the actor scale',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc, [0, 0, 0], { worldSize: 1 });
      scene.actor.getProperty().setPointSize(1);

      scene.camera.setViewAngle(60);
      const reference = redPixels(await capture(scene));
      scene.camera.setViewAngle(30);
      scene.camera.setExplicitProjectionMatrix(
        mat4.perspective(mat4.create(), Math.PI / 3, 1, 0.5, 50)
      );
      const explicit = redPixels(await capture(scene));
      expect(reference).toBeGreaterThan(100);
      expect(explicit / reference).toBeGreaterThan(0.85);
      expect(explicit / reference).toBeLessThan(1.15);
      scene.camera.setExplicitProjectionMatrix(null);

      // A parallel scale of 4 shows 12 px per unit in a 96 px viewport,
      // independent of distance.
      scene.camera.setParallelProjection(true);
      scene.camera.setParallelScale(4);
      const parallelNear = redPixels(await capture(scene));
      placeCamera(scene.camera, 10);
      const parallelFar = redPixels(await capture(scene));
      expect(Math.sqrt(parallelNear)).toBeGreaterThan(10);
      expect(Math.sqrt(parallelNear)).toBeLessThan(14);
      expect(Math.abs(parallelNear - parallelFar)).toBeLessThanOrEqual(4);

      scene.actor.setScale(2, 2, 2);
      const scaled = redPixels(await capture(scene));
      expect(scaled / parallelFar).toBeGreaterThan(3.2);
      expect(scaled / parallelFar).toBeLessThan(4.8);
    } finally {
      gc.releaseResources();
    }
  }
);
