import { expect, it } from 'vitest';
import { mat4 } from 'gl-matrix';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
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
  createWebGPUView,
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 96;
const CENTER = SIZE / 2;

// Red points drawn by a vtkPointSpriteMapper in a WebGPU view, looking down
// -z at the origin.
async function createScene(gc, coordinates, options = {}) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const view = await createWebGPUView(gc, renderWindow, SIZE);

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

// Points on a grid of canvas pixels, 8 apart and each at another offset from the
// pixel centers, for a camera from setPixelCamera().
const GRID = Array.from({ length: 100 }, (_, i) => [
  12 + 8 * (i % 10) + 0.05 + (i % 10) / 10,
  12 + 8 * Math.floor(i / 10) + 0.05 + Math.floor(i / 10) / 10,
]);
const GRID_COORDINATES = GRID.flatMap(([x, y]) => [x - CENTER, y - CENTER, 0]);

// One world unit is one canvas pixel, with the origin at the canvas center.
function setPixelCamera(camera) {
  camera.setParallelProjection(true);
  camera.setParallelScale(CENTER);
}

// The points of the grid that light a pixel around them.
const litGridPoints = (image) =>
  GRID.filter(([x, y]) =>
    [-1, 0, 1].some((dx) =>
      [-1, 0, 1].some(
        (dy) => rgbaAt(image, Math.floor(x) + dx, Math.floor(y) + dy)[0] > 40
      )
    )
  ).length;

const isRed = ([r, g, b]) => r > 180 && g < 40 && b < 40;
const redPixels = (image) => countLitPixels(image, isRed);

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

      // The scale doubles a world size too.
      scene.mapper.setPointSizeScale(2);
      const doubled = redPixels(await capture(scene));
      expect(doubled / far).toBeGreaterThan(3.2);
      expect(doubled / far).toBeLessThan(4.8);
      scene.mapper.setPointSizeScale(1);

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

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU sprites preserve colors, placement and vertex-cell order across layouts',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc, [-0.5, 0, 0, 0, 0, 0, 0.5, 0, 0]);
      const { actor, mapper, polyData } = scene;
      const pointData = polyData.getPointData();
      const positionOffset = 100_000_000;
      polyData
        .getPoints()
        .setData(
          Float64Array.of(
            positionOffset - 0.5,
            0,
            0,
            positionOffset,
            0,
            0,
            positionOffset + 0.5,
            0,
            0
          ),
          3
        );
      polyData.getVerts().setData(Uint32Array.of(2, 2, 0));
      const rgba = Uint8Array.of(
        213,
        37,
        61,
        185,
        219,
        255,
        0,
        255,
        71,
        139,
        219,
        231
      );
      pointData.setScalars(
        vtkDataArray.newInstance({
          numberOfComponents: 4,
          values: rgba,
        })
      );
      pointData.addArray(
        vtkDataArray.newInstance({
          name: 'reference',
          numberOfComponents: 4,
          values: Float32Array.from(rgba, (c) => c / 255),
        })
      );
      pointData.addArray(
        vtkDataArray.newInstance({
          name: 'fade',
          values: Float32Array.of(0.0, 1.0, 1.0),
        })
      );
      mapper.setCoordinateShiftAndScaleEnabled(true);
      actor.setPosition(-positionOffset, 0, 0);
      actor.getProperty().setPointSize(8);
      actor.getProperty().setOpacity(0.7);
      const packed = await capture(scene);
      expect(rgbaAt(packed, CENTER - 18, CENTER)[0]).toBeGreaterThan(45);
      expect(rgbaAt(packed, CENTER, CENTER).slice(0, 3)).toEqual([0, 0, 0]);
      expect(rgbaAt(packed, CENTER + 18, CENTER)[2]).toBeGreaterThan(80);

      mapper.setDirectColorArray('reference');
      expect((await capture(scene)).data).toEqual(packed.data);
      mapper.setDirectColorArray(null);
      mapper.setOpacityArray('fade');
      const faded = await capture(scene);
      expect(rgbaAt(faded, CENTER - 18, CENTER).slice(0, 3)).toEqual([0, 0, 0]);
      expect(rgbaAt(faded, CENTER + 18, CENTER)[2]).toBeGreaterThan(80);
      mapper.setOpacityArray(null);
      expect((await capture(scene)).data).toEqual(packed.data);

      mapper.setScaleFactor(0.12);
      expect(countLitPixels(await capture(scene))).not.toBe(
        countLitPixels(packed)
      );
      mapper.setScaleFactor(0);
      expect((await capture(scene)).data).toEqual(packed.data);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU sprites preserve mapped scalar colors and uncolored actor color',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc, [-0.5, 0, 0, 0.5, 0, 0]);
      const { actor, mapper, polyData } = scene;
      const pointData = polyData.getPointData();
      pointData.setScalars(
        vtkDataArray.newInstance({
          values: Float32Array.of(0.24, 0.78),
        })
      );
      mapper.setColorModeToMapScalars();
      mapper.setScalarRange(0, 1);
      actor.getProperty().setPointSize(6);
      const mapped = await capture(scene);
      const color = (image, x) => rgbaAt(image, CENTER + x, CENTER).slice(0, 3);
      expect(color(mapped, -18)).not.toEqual(color(mapped, 18));
      const lut = mapper.getColorMapColors().getData();
      pointData.addArray(
        vtkDataArray.newInstance({
          name: 'lutReference',
          numberOfComponents: 4,
          values: Float32Array.from(lut, (c) => c / 255),
        })
      );
      mapper.setDirectColorArray('lutReference');
      expect((await capture(scene)).data).toEqual(mapped.data);

      mapper.setScalarVisibility(false);
      actor.getProperty().setColor(0, 1, 0);
      expect(color(await capture(scene), -18)).toEqual([0, 255, 0]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([1, 2, 3])(
  'WebGPU world-sized sprites stay visible in an image reduced by %s',
  async (factor) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc, GRID_COORDINATES, {
        worldSize: 0.001,
      });
      setPixelCamera(scene.camera);
      scene.view.setMultiSample(1);
      const forwardPass = gc.registerResource(
        vtkWebGPUForwardPass.newInstance()
      );
      forwardPass.setImageReductionFactor(factor);
      scene.view.setRenderPasses([forwardPass]);
      for (const pointSize of [1, 0.5]) {
        scene.actor.getProperty().setPointSize(pointSize);
        expect(litGridPoints(await capture(scene))).toBe(GRID.length);
      }
      scene.mapper.setWorldSize(0);
      scene.actor.getProperty().setPointSize(0);
      scene.mapper.setCircle(true);
      expect(litGridPoints(await capture(scene))).toBe(0);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU sprites stay visible in a viewport that the reduced image rounds down',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      // The viewport covers 10 of the 96 canvas pixels and 2 of the 25 pixels of
      // the reduced image, so one of those is 5 canvas pixels wide here and 3.84
      // in the whole image.
      const scene = await createScene(gc, [0, 0, 0]);
      setPixelCamera(scene.camera);
      scene.renderer.setViewport(48 / SIZE, 0, 58 / SIZE, 1);
      scene.view.setMultiSample(1);
      const forwardPass = gc.registerResource(
        vtkWebGPUForwardPass.newInstance()
      );
      forwardPass.setImageReductionFactor(3.9);
      scene.view.setRenderPasses([forwardPass]);
      scene.actor.getProperty().setPointSize(2);
      for (let x = 0.25; x < 5; x += 0.5) {
        scene.actor.setPosition(x, 0, 0);
        expect(redPixels(await capture(scene))).toBeGreaterThan(0);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([1, 2])(
  'WebGPU small round sprites stay visible in an image reduced by %s',
  async (factor) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc, GRID_COORDINATES, { circle: true });
      setPixelCamera(scene.camera);
      scene.view.setMultiSample(1);
      const forwardPass = gc.registerResource(
        vtkWebGPUForwardPass.newInstance()
      );
      forwardPass.setImageReductionFactor(factor);
      scene.view.setRenderPasses([forwardPass]);
      for (const pointSize of [1, 1.4, 1.6, 2.8, 3.2]) {
        scene.actor.getProperty().setPointSize(pointSize);
        expect(litGridPoints(await capture(scene))).toBe(GRID.length);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['sprites', 0],
  ['splats', 0.1],
])(
  'WebGPU %s take one color tuple for all points and no color from too few',
  async (name, scaleFactor) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc, [-0.5, 0, 0, 0, 0, 0, 0.5, 0, 0], {
        emissive: false,
        scaleFactor,
      });
      const { actor, mapper, polyData } = scene;
      actor.getProperty().setPointSize(6);
      actor.getProperty().setColor(0, 0, 1);
      const scalars = vtkDataArray.newInstance({
        name: 'mapped',
        numberOfComponents: 3,
        values: Uint8Array.of(0, 255, 0),
      });
      polyData.getFieldData().addArray(scalars);
      mapper.setScalarModeToUseFieldData();
      mapper.setColorByArrayName('mapped');
      const colors = async () => {
        const image = await capture(scene);
        return [-18, 0, 18].map((x) =>
          rgbaAt(image, CENTER + x, CENTER)
            .slice(0, 3)
            .map((value) => value > 128)
        );
      };
      const green = [false, true, false];
      expect(await colors()).toEqual([green, green, green]);

      scalars.setData(Uint8Array.of(0, 255, 0, 0, 255, 0), 3);
      polyData.modified();
      const blue = [false, false, true];
      expect(await colors()).toEqual([blue, blue, blue]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU opaque square sprites cover whole pixels and respect opaque depth',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      // A 7 by 7 grid about 4 px apart around the center.
      const coordinates = [];
      for (let y = -3; y <= 3; y++) {
        for (let x = -3; x <= 3; x++) {
          coordinates.push(x / 9, y / 9, 0);
        }
      }
      const scene = await createScene(gc, coordinates);
      scene.actor.setForceOpaque(true);
      scene.actor.getProperty().setPointSize(1);
      const single = await capture(scene);
      expect(redPixels(single)).toBe(49);
      // Each point is one full-color pixel, not blended with the background.
      let pure = 0;
      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          const [r, g, b] = rgbaAt(single, x, y);
          if (r === 255 && g === 0 && b === 0) pure++;
        }
      }
      expect(pure).toBe(49);

      scene.actor.getProperty().setPointSize(2);
      expect(redPixels(await capture(scene))).toBe(4 * 49);
      scene.mapper.setPointSizeScale(0.5);
      expect(redPixels(await capture(scene))).toBe(49);

      const occluder = addPlane(gc, scene.renderer, 1, 0.5);
      expect(redPixels(await capture(scene))).toBe(0);
      occluder.setPosition(0, 0, -2);
      expect(redPixels(await capture(scene))).toBe(49);
    } finally {
      gc.releaseResources();
    }
  }
);
