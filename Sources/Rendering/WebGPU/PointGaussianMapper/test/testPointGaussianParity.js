import { expect, it, vi } from 'vitest';

import macro from 'vtk.js/Sources/macros';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPointGaussianMapper from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper';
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
  expect(
    navigator.gpu,
    'the WebGPU browser job must expose WebGPU'
  ).toBeDefined();
  await new Promise((resolve) => {
    const ready = view.onInitialized(() => {
      ready.unsubscribe();
      resolve();
    });
    view.initialize();
  });
}

async function createScene(gc, api, polyData, options, parallel) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView(api));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  if (api === 'WebGPU') {
    await initializeWebGPU(view);
  }

  const mapper = gc.registerResource(
    vtkPointGaussianMapper.newInstance(options)
  );
  mapper.setInputData(polyData);
  mapper.setColorModeToDirectScalars();
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);

  const camera = renderer.getActiveCamera();
  camera.setPosition(0, 0, 8);
  camera.setFocalPoint(0, 0, 0);
  camera.setClippingRange(1, 20);
  camera.setParallelProjection(parallel);
  camera.setParallelScale(2);
  return { renderWindow, renderer, view, mapper, actor };
}

// Bytes that one frame uploads or allocates, by buffer label.
function renderBytes({ renderWindow, view }) {
  const device = view.getDevice().getHandle();
  const create = vi.spyOn(device, 'createBuffer');
  const write = vi.spyOn(device.queue, 'writeBuffer');
  try {
    renderWindow.render();
    const bytes = {};
    const add = (label, size) => {
      bytes[label] = (bytes[label] ?? 0) + size;
    };
    create.mock.calls.forEach(([{ label, size }]) => add(label, size));
    write.mock.calls.forEach(([{ label }, , data]) =>
      add(label, data.byteLength)
    );
    return bytes;
  } finally {
    create.mockRestore();
    write.mockRestore();
  }
}

function pointArray(gc, polyData, name, components, values) {
  const array = gc.registerResource(
    vtkDataArray.newInstance({
      name,
      numberOfComponents: components,
      values: Float32Array.from(values),
    })
  );
  polyData.getPointData().addArray(array);
  return array;
}

async function anisotropicFootprint(api, parallel) {
  const gc = testUtils.createGarbageCollector();
  try {
    const polyData = createPolyData(gc, [0, 0, 0], [255, 0, 0]);
    polyData.getVerts().setData(Uint32Array.of(1, 0));
    pointArray(gc, polyData, 'scale', 3, [0.55, 0.12, 0.16]);
    pointArray(gc, polyData, 'rotation', 4, [
      Math.cos(Math.PI / 8),
      0,
      0,
      Math.sin(Math.PI / 8),
    ]);
    const scene = await createScene(
      gc,
      api,
      polyData,
      {
        emissive: false,
        anisotropic: true,
        scaleArray: 'scale',
        rotationArray: 'rotation',
      },
      parallel
    );
    const image = await capture(scene);
    return {
      area: countLitPixels(image),
      center: rgbaAt(image, CENTER, CENTER)[0],
      major: rgbaAt(image, CENTER + 7, CENTER + 7)[0],
      minor: rgbaAt(image, CENTER + 7, CENTER - 7)[0],
    };
  } finally {
    gc.releaseResources();
  }
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([false, true])(
  'WebGPU projects a rotated Gaussian footprint (parallel: %s)',
  async (parallel) => {
    const gpu = await anisotropicFootprint('WebGPU', parallel);
    expect(gpu.center).toBeGreaterThan(100);
    expect(gpu.area).toBeGreaterThan(50);
    expect(gpu.area).toBeLessThan(900);
    expect(gpu.major).toBeGreaterThan(gpu.minor + 35);
    if (!__VTK_TEST_NO_WEBGL__) {
      const gl = await anisotropicFootprint('WebGL', parallel);
      expect(Math.abs(gpu.area - gl.area)).toBeLessThan(0.2 * gl.area);
      for (const pixel of ['center', 'major', 'minor']) {
        expect(Math.abs(gpu[pixel] - gl[pixel])).toBeLessThan(30);
      }
    }
  }
);

function addOccluder(gc, renderer) {
  const plane = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-1.4, -0.5, 1],
      point1: [-0.2, -0.5, 1],
      point2: [-1.4, 0.5, 1],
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

async function renderReplacements(api) {
  const gc = testUtils.createGarbageCollector();
  try {
    const polyData = createPolyData(
      gc,
      [-0.75, 0, 0, 0.75, 0, 0],
      [255, 0, 0, 16, 0, 0, 255, 16]
    );
    const opacity = pointArray(gc, polyData, 'density', 1, [0.65, 0.65]);
    const order = gc.registerResource(
      vtkDataArray.newInstance({ values: Uint32Array.of(0, 1) })
    );
    const scene = await createScene(
      gc,
      api,
      polyData,
      {
        emissive: false,
        scaleFactor: 0.25,
        opacityArray: 'density',
        pointOrder: order,
      },
      true
    );
    const left = (image) => rgbaAt(image, 30, CENTER);
    const right = (image) => rgbaAt(image, 66, CENTER);
    const full = await capture(scene);
    order.setData(Uint32Array.of(1));
    opacity.setData(Float32Array.of(0.65, 0.25));
    const subset = await capture(scene);

    // Removing the actor clears the presentation. Re-adding it draws the new
    // subset and applies opaque depth from the rest of the scene.
    scene.renderer.removeActor(scene.actor);
    const empty = await capture(scene);
    const occluder = addOccluder(gc, scene.renderer);
    order.setData(Uint32Array.of(0));
    scene.renderer.addActor(scene.actor);
    const occluded = await capture(scene);
    occluder.setPosition(0, 0, -2);
    const revealed = await capture(scene);

    // Weighted OIT combines overlapping splats independent of point order.
    polyData.getPoints().setData(Float32Array.of(0.75, 0, 0, 0.75, 0, 0), 3);
    order.setData(Uint32Array.of(0, 1));
    const mixed = await capture(scene);
    order.setData(Uint32Array.of(1, 0));
    const reversed = await capture(scene);
    return {
      fullLeft: left(full),
      fullRight: right(full),
      subsetLeft: left(subset),
      subsetRight: right(subset),
      emptyLeft: left(empty),
      emptyRight: right(empty),
      occludedLeft: left(occluded),
      revealedLeft: left(revealed),
      revealedRight: right(revealed),
      mixed: right(mixed),
      reversed: right(reversed),
    };
  } finally {
    gc.releaseResources();
  }
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU replaces ordered subsets, applies opacity and tests opaque depth',
  async () => {
    const gpu = await renderReplacements('WebGPU');
    expect(gpu.fullLeft[0]).toBeGreaterThan(100);
    expect(gpu.fullRight[2]).toBeGreaterThan(100);
    expect(gpu.subsetLeft.slice(0, 3)).toEqual([0, 0, 0]);
    expect(gpu.subsetRight[2]).toBeGreaterThan(25);
    expect(gpu.subsetRight[2]).toBeLessThan(gpu.fullRight[2] - 30);
    expect(gpu.emptyLeft.slice(0, 3)).toEqual([0, 0, 0]);
    expect(gpu.emptyRight.slice(0, 3)).toEqual([0, 0, 0]);
    expect(gpu.occludedLeft[0]).toBeLessThan(5);
    expect(gpu.occludedLeft[1]).toBeGreaterThan(160);
    expect(gpu.revealedLeft[0]).toBeGreaterThan(100);
    expect(gpu.revealedRight.slice(0, 3)).toEqual([0, 0, 0]);
    expect(gpu.mixed[0]).toBeGreaterThan(25);
    expect(gpu.mixed[2]).toBeGreaterThan(25);
    for (const channel of [0, 1, 2]) {
      expect(
        Math.abs(gpu.reversed[channel] - gpu.mixed[channel])
      ).toBeLessThanOrEqual(2);
    }
    if (!__VTK_TEST_NO_WEBGL__) {
      const gl = await renderReplacements('WebGL');
      for (const [name, gpuPixel] of Object.entries(gpu)) {
        for (const channel of [0, 1, 2]) {
          expect(
            Math.abs(gpuPixel[channel] - gl[name][channel]),
            name
          ).toBeLessThan(30);
        }
      }
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU adds emissive splats in front of opaque depth in either actor order',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const polyData = createPolyData(gc, [-0.75, 0, 0], [128, 0, 0]);
      polyData.getVerts().setData(Uint32Array.of(1, 0));
      const scene = await createScene(
        gc,
        'WebGPU',
        polyData,
        { emissive: true, scaleFactor: 0.25 },
        true
      );
      addOccluder(gc, scene.renderer);
      for (const splatLast of [false, true]) {
        if (splatLast) {
          scene.renderer.removeActor(scene.actor);
          scene.renderer.addActor(scene.actor);
        }
        scene.actor.setPosition(0, 0, 2);
        const front = rgbaAt(await capture(scene), 30, CENTER);
        expect(front[0]).toBeGreaterThan(75);
        expect(front[1]).toBeGreaterThan(240);

        scene.actor.setPosition(0, 0, 0);
        const behind = rgbaAt(await capture(scene), 30, CENTER);
        expect(behind.slice(0, 3)).toEqual([0, 255, 0]);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU fixed-size points ignore splat order and refresh after a dataset modification',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const polyData = createPolyData(
        gc,
        [-0.75, 0, 0, 0.75, 0, 0],
        [255, 0, 0, 0, 0, 255]
      );
      const pointOrder = gc.registerResource(
        vtkDataArray.newInstance({ values: Uint32Array.of(0) })
      );
      const scene = await createScene(
        gc,
        'WebGPU',
        polyData,
        { emissive: false, scaleFactor: 0, pointOrder },
        true
      );
      scene.actor.getProperty().setPointSize(9);

      const before = await capture(scene);
      expect(rgbaAt(before, 30, CENTER)[0]).toBeGreaterThan(180);
      expect(rgbaAt(before, 66, CENTER)[2]).toBeGreaterThan(180);
      expect(rgbaAt(before, CENTER, CENTER)[2]).toBe(0);

      polyData.getPoints().getData()[3] = 0;
      polyData.modified();
      const after = await capture(scene);
      expect(rgbaAt(after, 66, CENTER)[2]).toBe(0);
      expect(rgbaAt(after, CENTER, CENTER)[2]).toBeGreaterThan(180);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU uploads 16 bytes for a fixed-size point with a mapped color',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const polyData = createPolyData(gc, [0, 0, 0], [255, 0, 0]);
      const scene = await createScene(
        gc,
        'WebGPU',
        polyData,
        { emissive: false, scaleFactor: 0 },
        true
      );
      scene.actor.getProperty().setPointSize(9);
      expect(renderBytes(scene).splatData).toBe(16);
      const compact = await capture(scene);
      expect(rgbaAt(compact, CENTER, CENTER)[0]).toBeGreaterThan(180);

      // Points with an opacity of their own draw the same picture from the
      // tuples of splats.
      pointArray(gc, polyData, 'density', 1, [1]);
      scene.mapper.setOpacityArray('density');
      expect(renderBytes(scene).splatData).toBe(64);
      expect((await capture(scene)).data).toEqual(compact.data);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU draws the points of the verts cells',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const polyData = createPolyData(
        gc,
        [-0.75, 0, 0, 0, 0, 0, 0.75, 0, 0],
        [255, 0, 0, 255, 0, 0, 255, 0, 0]
      );
      const verts = polyData.getVerts();
      verts.setData(Uint32Array.of(1, 0, 1, 1, 1, 2));
      const scene = await createScene(
        gc,
        'WebGPU',
        polyData,
        { emissive: false, scaleFactor: 0.1 },
        true
      );
      const lit = async () => {
        const image = await capture(scene);
        return [30, CENTER, 66].map((x) => rgbaAt(image, x, CENTER)[0] > 100);
      };
      // One cell per point, in order, needs no list of point ids, only the
      // element that a bound array must have.
      expect(renderBytes(scene).splatOrder).toBe(4);
      expect(await lit()).toEqual([true, true, true]);

      verts.setData(Uint32Array.of(2, 2, 0));
      expect(renderBytes(scene).splatOrder).toBe(8);
      expect(await lit()).toEqual([true, false, true]);

      verts.setData(Uint32Array.of(2, 0, 1, 1, 2));
      expect(await lit()).toEqual([true, true, true]);

      const errors = [];
      macro.setLoggerFunction('error', (...args) =>
        errors.push(args.join(' '))
      );
      try {
        verts.setData(Uint32Array.of(1, 0, 1, 3));
        expect(await lit()).toEqual([false, false, false]);
        expect(errors.join()).toContain('outside the input');
      } finally {
        macro.setLoggerFunction('error', console.error);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU uploads points with mapped colors once',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const polyData = createPolyData(gc, [0, 0, 0], [255, 0, 0]);
      const scene = await createScene(
        gc,
        'WebGPU',
        polyData,
        { emissive: false },
        true
      );
      expect(renderBytes(scene).splatData).toBe(64);
      expect(renderBytes(scene).splatData).toBeUndefined();

      // An edit of the lookup table still reaches the points.
      scene.mapper.setColorModeToMapScalars();
      const table = scene.mapper.getLookupTable();
      table.setHueRange(0, 0);
      expect(rgbaAt(await capture(scene), CENTER, CENTER)[1]).toBe(0);
      table.setHueRange(1 / 3, 1 / 3);
      const [red, green] = rgbaAt(await capture(scene), CENTER, CENTER);
      expect(green).toBeGreaterThan(red + 100);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([false, true])(
  'keeps rotated splat footprints crossing viewport edges and corners (parallel: %s)',
  async (parallel) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const nearDepth = 1.1;
      const nearScale = parallel ? 1 : nearDepth / 8;
      const [sx, sy, sz] = [1.5, 0.65, 1];
      const polyData = createPolyData(
        gc,
        [
          2.13 / sx,
          0.08 / sy,
          0,
          -2.08 / sx,
          -2.08 / sy,
          0,
          0,
          (2.12 * nearScale) / sy,
          8 - nearDepth,
          3.6 / sx,
          3.6 / sy,
          0,
        ],
        [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]
      );
      pointArray(gc, polyData, 'scale', 3, [
        0.35,
        0.12,
        0.15,
        0.35,
        0.13,
        0.15,
        0.2 * nearScale,
        0.2 * nearScale,
        0.015 * nearScale,
        0.025,
        0.025,
        0.025,
      ]);
      const rotated = [Math.cos(Math.PI / 8), 0, 0, Math.sin(Math.PI / 8)];
      pointArray(gc, polyData, 'rotation', 4, [
        ...rotated,
        ...rotated,
        1,
        0,
        0,
        0,
        ...rotated,
      ]);
      pointArray(gc, polyData, 'density', 1, [2, 2, 2, 2]);
      const scene = await createScene(
        gc,
        'WebGPU',
        polyData,
        {
          anisotropic: true,
          emissive: false,
          scaleArray: 'scale',
          opacityArray: 'density',
          rotationArray: 'rotation',
        },
        parallel
      );
      scene.actor.setScale(sx, sy, sz);
      scene.view.setMultiSample(1);
      if (!parallel) {
        const camera = scene.renderer.getActiveCamera();
        camera.setViewAngle((2 * Math.atan(2 / 8) * 180) / Math.PI);
      }

      for (const [usePowerOpacity, dilation] of [
        [false, 0],
        [false, 0.3],
        [true, 0],
        [true, 0.3],
      ]) {
        scene.mapper.setUsePowerOpacity(usePowerOpacity);
        scene.mapper.setScreenDilation(dilation);
        scene.mapper.setLowpassMatrix(0, 0, 0);
        const clipped = await capture(scene);
        // A nonzero covariance filter takes the general path. These values
        // round away at the projected scales in this scene.
        scene.mapper.setLowpassMatrix(1e-20, 0, 1e-20);
        const general = await capture(scene);
        expect(clipped.data).toEqual(general.data);

        expect(rgbaAt(clipped, SIZE - 2, CENTER)[0]).toBeGreaterThan(30);
        expect(rgbaAt(clipped, 1, 1)[1]).toBeGreaterThan(30);
        expect(rgbaAt(clipped, CENTER, SIZE - 2)[2]).toBeGreaterThan(30);
        expect(rgbaAt(clipped, SIZE - 2, SIZE - 2).slice(0, 3)).toEqual([
          0, 0, 0,
        ]);
      }
    } finally {
      gc.releaseResources();
    }
  }
);
