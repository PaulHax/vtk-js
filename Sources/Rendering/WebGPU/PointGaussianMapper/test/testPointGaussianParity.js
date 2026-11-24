import { expect, it } from 'vitest';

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
import vtkConvolution2DPass from 'vtk.js/Sources/Rendering/WebGPU/Convolution2DPass';
import vtkForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkSourceOverTranslucentPass from 'vtk.js/Sources/Rendering/WebGPU/SourceOverTranslucentPass';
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

const TRANSPARENT_SIZE = 66;
const TRANSPARENT_CENTER = 32;
const HALF_RED = [255, 0, 0, 128];
const CLEAR = [0, 0, 0, 0];

async function readImages({ renderWindow, view }) {
  const capture = view.captureNextImage();
  renderWindow.render();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = TRANSPARENT_SIZE;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(view.getCanvas(), 0, 0);
  return {
    displayed: ctx.getImageData(0, 0, TRANSPARENT_SIZE, TRANSPARENT_SIZE),
    captured: await testUtils.getImageDataFromURI(await capture),
  };
}

function expectPixel(images, x, y, rgba) {
  for (const [source, image] of Object.entries(images)) {
    const pixel = rgbaAt(image, x, y);
    pixel.forEach((channel, i) => {
      expect(
        Math.abs(channel - rgba[i]),
        `${source} pixel (${x}, ${y}) was [${pixel}], expected [${rgba}]`
      ).toBeLessThanOrEqual(2);
    });
  }
}

it.skipIf(!__VTK_TEST_WEBGPU__).each(['weighted', 'ordered'])(
  'preserves transparent Gaussian color on the canvas and in capture (%s)',
  async (blend) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const polyData = createPolyData(gc, [0, 0, 0]);
      pointArray(gc, polyData, 'rgba', 4, [1, 0, 0, 0.5]);
      const scene = await createScene(
        gc,
        'WebGPU',
        polyData,
        { directColorArray: 'rgba', emissive: false, scaleFactor: 0.3 },
        true
      );
      const { renderer, renderWindow, view } = scene;
      view.setSize(TRANSPARENT_SIZE, TRANSPARENT_SIZE);
      if (blend === 'ordered') {
        const translucentPass = gc.registerResource(
          vtkSourceOverTranslucentPass.newInstance()
        );
        view.setRenderPasses([
          gc.registerResource(vtkForwardPass.newInstance({ translucentPass })),
        ]);
      }
      renderer.getActiveCamera().setParallelScale(1);
      renderer.setBackground(0, 0, 0, 0);
      let images = await readImages(scene);
      expectPixel(images, TRANSPARENT_CENTER, TRANSPARENT_CENTER, HALF_RED);
      expectPixel(images, 1, 1, CLEAR);

      renderer.setBackground(0, 0, 1, 1);
      images = await readImages(scene);
      expectPixel(
        images,
        TRANSPARENT_CENTER,
        TRANSPARENT_CENTER,
        [128, 0, 127, 255]
      );
      expectPixel(images, 1, 1, [0, 0, 255, 255]);

      // Transparent color must replace the previous opaque background, and
      // the second viewport must not obscure or lose the first on resolve.
      renderer.setBackground(0, 0, 0, 0);
      renderer.setViewport(0, 0, 0.5, 1);
      const right = gc.registerResource(vtkRenderer.newInstance());
      right.setViewport(0.5, 0, 1, 1);
      right.setBackground(0, 1, 0, 0.5);
      renderWindow.addRenderer(right);
      view.setMultiSample(4);
      images = await readImages(scene);
      expectPixel(images, 16, TRANSPARENT_CENTER, HALF_RED);
      expectPixel(images, 1, 1, CLEAR);
      expectPixel(images, TRANSPARENT_SIZE - 2, 1, [0, 255, 0, 128]);

      renderer.removeActor(scene.actor);
      const detached = await readImages(scene);
      expectPixel(detached, 16, TRANSPARENT_CENTER, CLEAR);
      expectPixel(detached, TRANSPARENT_SIZE - 2, 1, [0, 255, 0, 128]);

      // An overlapping layer already includes lower-layer color. The final
      // blit must not composite that background a second time.
      renderer.setViewport(0, 0, 1, 1);
      renderer.addActor(scene.actor);
      right.setViewport(0, 0, 1, 1);
      right.setLayer(1);
      renderWindow.setNumberOfLayers(2);
      // With MSAA the empty overlay must preserve the lower translucent
      // composite, not resolve the lower opaque samples over it.
      images = await readImages(scene);
      expectPixel(images, TRANSPARENT_CENTER, TRANSPARENT_CENTER, HALF_RED);
      expectPixel(images, 1, 1, CLEAR);

      right.setActiveCamera(renderer.getActiveCamera());
      renderer.removeActor(scene.actor);
      renderer.setBackground(0, 1, 0, 0.5);
      right.addActor(scene.actor);
      view.setMultiSample(1);
      images = await readImages(scene);
      expectPixel(
        images,
        TRANSPARENT_CENTER,
        TRANSPARENT_CENTER,
        [170, 85, 0, 191]
      );
      expectPixel(images, 1, 1, [0, 255, 0, 128]);

      right.removeActor(scene.actor);
      renderWindow.removeRenderer(right);
      renderWindow.setNumberOfLayers(1);
      renderer.setBackground(0, 0, 0, 0);
      renderer.addActor(scene.actor);
      view.setRenderPasses([
        gc.registerResource(
          vtkConvolution2DPass.newInstance({
            kernelDimension: 1,
            kernel: [1],
            delegates: view.getRenderPasses(),
          })
        ),
      ]);
      images = await readImages(scene);
      expectPixel(images, TRANSPARENT_CENTER, TRANSPARENT_CENTER, HALF_RED);
      expectPixel(images, 1, 1, CLEAR);
    } finally {
      gc.releaseResources();
    }
  }
);
