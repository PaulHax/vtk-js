import { mat4 } from 'gl-matrix';
import { expect, it, vi } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkPointGaussianMapper from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import {
  capture,
  createWebGPUView,
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUGaussianPageStorage, {
  HARMONICS_TUPLE_BYTES,
  packGaussianHarmonics,
  packGaussianTuples,
} from 'vtk.js/Sources/Rendering/WebGPU/GaussianPageStorage';
import vtkWebGPUSourceOverTranslucentPass from 'vtk.js/Sources/Rendering/WebGPU/SourceOverTranslucentPass';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const IMAGE_SIZE = 96;
const IDENTITY_MATRIX = [1, 0, 0, 0, 1, 0, 0, 0, 1];
// Inverse of a 90 degree Z rotation.
const INVERSE_Z_ROTATION = [0, 1, 0, -1, 0, 0, 0, 0, 1];

// Evaluate the KHR expansion directly for comparison with the shader.
function evaluateBasis(dc, coefficients, degree, direction) {
  const length = Math.hypot(...direction);
  const [x, y, z] = length > 0 ? direction.map((v) => v / length) : [0, 0, 1];
  const basis = [
    -0.4886025119029199 * y,
    0.4886025119029199 * z,
    -0.4886025119029199 * x,
    1.092548430592079 * x * y,
    -1.092548430592079 * y * z,
    0.31539156525252 * (2 * z * z - x * x - y * y),
    -1.092548430592079 * x * z,
    0.5462742152960395 * (x * x - y * y),
    -0.5900435899266435 * y * (3 * x * x - y * y),
    2.890611442640554 * x * y * z,
    -0.4570457994644657 * y * (4 * z * z - x * x - y * y),
    0.3731763325901154 * z * (2 * z * z - 3 * x * x - 3 * y * y),
    -0.4570457994644657 * x * (4 * z * z - x * x - y * y),
    1.445305721320277 * z * (x * x - y * y),
    -0.5900435899266435 * x * (x * x - 3 * y * y),
  ];
  const rgb = [...dc];
  for (let i = 0; i < (degree + 1) ** 2 - 1; i++) {
    for (let component = 0; component < 3; component++) {
      rgb[component] += (basis[i] * coefficients[i * 3 + component]) / 128;
    }
  }
  return rgb.map((sample) => Math.max(0, sample));
}

const rgbBytes = (color) =>
  color.map((sample) => Math.round(255 * Math.min(1, sample)));

// Only X changes the balance of red and blue.
const VIOLET = [0.5, 0, 0.5];
const RED_ALONG_X = [0, 0, 0, 0, 0, 0, 127, 0, -127];

function seededCoefficients(seed, count) {
  let snapshot = seed;
  return Array.from({ length: count }, () => {
    snapshot = (snapshot * 1103515245 + 12345) % 2147483648;
    return (snapshot % 96) - 48;
  });
}

async function buildScene(
  resources,
  {
    degree: shOrder,
    splats: gaussians,
    eye: eyePosition,
    parallel: parallelProjection = true,
  }
) {
  const track = resources.registerResource;
  const renderTarget = track(vtkRenderWindow.newInstance());
  const sceneRenderer = track(
    vtkRenderer.newInstance({ background: [0, 0, 0] })
  );
  renderTarget.addRenderer(sceneRenderer);
  const gpuView = await createWebGPUView(resources, renderTarget, IMAGE_SIZE);
  gpuView.setRenderPasses([
    track(
      vtkWebGPUForwardPass.newInstance({
        translucentPass: track(
          vtkWebGPUSourceOverTranslucentPass.newInstance()
        ),
      })
    ),
  ]);
  const pageStore = track(
    vtkWebGPUGaussianPageStorage.newInstance({
      pageTupleCount: gaussians.length,
      harmonicDegree: shOrder,
    })
  );
  pageStore.attachDevice(gpuView.getDevice());
  const pointPage = pageStore.allocatePage();
  pageStore.writeTuples(
    pointPage,
    0,
    packGaussianTuples({
      count: gaussians.length,
      positions: gaussians.flatMap(({ position: location }) => location),
      opacities: gaussians.map(({ opacity: alpha = 1 }) => alpha),
      scales: gaussians.flatMap(({ sigma: stdDev }) => [
        stdDev,
        stdDev,
        stdDev,
      ]),
      colors: gaussians.flatMap(({ dc }) => [...dc, 1]),
    })
  );
  if (shOrder) {
    pageStore.writeHarmonics(
      pointPage,
      0,
      packGaussianHarmonics({
        count: gaussians.length,
        degree: shOrder,
        coefficients: gaussians.flatMap(
          ({ coefficients: shCoefficients }) => shCoefficients
        ),
      })
    );
  }
  const pointMapper = track(
    vtkPointGaussianMapper.newInstance({ emissive: false, scaleFactor: 1 })
  );
  pointMapper.setPreparedPointPages({
    storage: pageStore,
    ranges: Uint32Array.of(pointPage, 0, gaussians.length),
  });
  const pointActor = track(vtkActor.newInstance());
  pointActor.setMapper(pointMapper);
  sceneRenderer.addActor(pointActor);
  const activeCamera = sceneRenderer.getActiveCamera();
  activeCamera.setParallelProjection(parallelProjection);
  activeCamera.setParallelScale(1);
  const fixture = {
    renderWindow: renderTarget,
    renderer: sceneRenderer,
    view: gpuView,
    storage: pageStore,
    mapper: pointMapper,
    actor: pointActor,
    page: pointPage,
  };
  fixture.lookFrom = (location, viewUp = [0, 0, 1]) => {
    activeCamera.setFocalPoint(0, 0, 0);
    activeCamera.setPosition(...location);
    activeCamera.setViewUp(...viewUp);
    activeCamera.setClippingRange(1, 40);
  };
  fixture.lookFrom(eyePosition);
  return fixture;
}

function sampleRGB(scene, image, point) {
  const [x, y] = scene.renderer.worldToNormalizedDisplay(...point, 1);
  return rgbaAt(
    image,
    Math.floor(x * IMAGE_SIZE),
    Math.floor(y * IMAGE_SIZE)
  ).slice(0, 3);
}

function expectRGB(actual, expected, tolerance = 2) {
  actual.forEach((sample, component) =>
    expect(Math.abs(sample - expected[component])).toBeLessThanOrEqual(
      tolerance
    )
  );
}

const ORIGIN_SPLAT = [
  {
    position: [0, 0, 0],
    sigma: 0.5,
    dc: VIOLET,
    coefficients: RED_ALONG_X,
  },
];

it('initializes page frames before notifying observers', () => {
  const storage = vtkWebGPUGaussianPageStorage.newInstance({
    harmonicDegree: 1,
  });
  const page = storage.allocatePage();
  storage.setPageHarmonicsFrame(page, INVERSE_Z_ROTATION);
  storage.releasePage(page);
  const snapshots = [];
  storage.onModified(() =>
    snapshots.push(
      Array.from({ length: storage.getPageCount() }, (_, index) =>
        storage.getPageHarmonicsFrame(index)
      )
    )
  );
  storage.grow(2);
  storage.allocatePage();
  expect(snapshots).toEqual([
    [INVERSE_Z_ROTATION, IDENTITY_MATRIX],
    [IDENTITY_MATRIX, IDENTITY_MATRIX],
  ]);
  storage.delete();
});

it('checks harmonic inputs and pads each point to a word', () => {
  expect(() =>
    vtkWebGPUGaussianPageStorage.newInstance({ harmonicDegree: 4 })
  ).toThrow();
  const plain = vtkWebGPUGaussianPageStorage.newInstance();
  expect(plain.getHarmonicDegree()).toBe(0);
  expect(() => plain.setPageHarmonicsFrame(0, IDENTITY_MATRIX)).toThrow();
  expect(HARMONICS_TUPLE_BYTES).toEqual([0, 12, 24, 48]);

  for (const count of [NaN, -1, 0.5]) {
    expect(() =>
      packGaussianHarmonics({
        count,
        degree: 1,
        coefficients: new Int8Array(9),
      })
    ).toThrow(/point count/);
  }
  expect(() =>
    packGaussianHarmonics({ count: 0, degree: 'length', coefficients: [] })
  ).toThrow(/degree/);

  const packed = packGaussianHarmonics({
    count: 2,
    degree: 1,
    coefficients: Int8Array.from([
      1, 2, 3, 4, 5, 6, 7, 8, 9, -1, -2, -3, -4, -5, -6, -7, -8, -9,
    ]),
  });
  expect(Array.from(packed)).toEqual([
    1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 0, 0, -1, -2, -3, -4, -5, -6, -7, -8, -9, 0,
    0, 0,
  ]);

  const pageStore = vtkWebGPUGaussianPageStorage.newInstance({
    pageTupleCount: 4,
    pageCount: 2,
    harmonicDegree: 3,
  });
  expect(pageStore.getHarmonicsTupleBytes()).toBe(48);
  expect(pageStore.getHarmonicsPageByteLength()).toBe(4 * 48);
  const pointPage = pageStore.allocatePage();
  expect(pageStore.getPageHarmonicsFrame(pointPage)).toEqual(IDENTITY_MATRIX);
  pageStore.setPageHarmonicsFrame(pointPage, INVERSE_Z_ROTATION);
  expect(() => pageStore.setPageHarmonicsFrame(pointPage, [1, 0, 0])).toThrow();
  expect(pageStore.grow(3)).toBe(true);
  expect(pageStore.getPageHarmonicsFrame(pointPage)).toEqual(
    INVERSE_Z_ROTATION
  );
  expect(pageStore.getPageHarmonicsFrame(2)).toEqual(IDENTITY_MATRIX);
  pageStore.releasePage(pointPage);
  expect(pageStore.allocatePage()).toBe(pointPage);
  expect(pageStore.getPageHarmonicsFrame(pointPage)).toEqual(IDENTITY_MATRIX);
  expect(() =>
    pageStore.writeHarmonics(pointPage, 0, new Int8Array(48))
  ).toThrow(/no device/);
  pageStore.delete();
  plain.delete();
});

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'reverses red and blue when the eye crosses the origin',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await buildScene(resources, {
        degree: 1,
        splats: ORIGIN_SPLAT,
        eye: [10, 0, 0],
      });
      const positiveX = sampleRGB(fixture, await capture(fixture), [0, 0, 0]);
      const red = rgbBytes(evaluateBasis(VIOLET, RED_ALONG_X, 1, [-1, 0, 0]));
      expect(red[0]).toBeGreaterThan(240);
      expect(red[2]).toBeLessThan(15);
      expectRGB(positiveX, red);

      fixture.lookFrom([-10, 0, 0]);
      const negativeX = sampleRGB(fixture, await capture(fixture), [0, 0, 0]);
      expectRGB(
        negativeX,
        rgbBytes(evaluateBasis(VIOLET, RED_ALONG_X, 1, [1, 0, 0]))
      );
      expect(negativeX[2]).toBeGreaterThan(240);

      fixture.lookFrom([0, 10, 0]);
      expectRGB(
        sampleRGB(fixture, await capture(fixture), [0, 0, 0]),
        [128, 0, 128]
      );
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'views splats from before the model transform of the camera',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await buildScene(resources, {
        degree: 1,
        splats: ORIGIN_SPLAT,
        eye: [10, 0, 0],
      });
      const camera = fixture.renderer.getActiveCamera();
      const center = async () =>
        sampleRGB(fixture, await capture(fixture), [0, 0, 0]);
      const colorAlong = (direction) =>
        rgbBytes(evaluateBasis(VIOLET, RED_ALONG_X, 1, direction));

      // Half a turn shows the other side of the splat.
      camera.setModelTransformMatrix(mat4.fromZRotation([], Math.PI));
      expectRGB(await center(), colorAlong([1, 0, 0]));

      camera.setModelTransformMatrix(mat4.fromScaling([], [1, 1, 2]));
      fixture.lookFrom([10, 0, 20], [0, 1, 0]);
      expectRGB(await center(), colorAlong([-10, 0, -10]));

      camera.setModelTransformMatrix(mat4.fromScaling([], [1, 1, 0]));
      expectRGB(await center(), colorAlong([-10, 0, -20]));
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'evaluates degree three along each splat direction',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      // Space splats far enough to sample each center in isolation.
      const coordinates = [
        [-0.7, -0.7, 0],
        [0.7, -0.7, 0.2],
        [-0.7, 0.7, -0.2],
        [0.7, 0.7, 0],
      ];
      const gaussians = coordinates.map((location, i) => ({
        position: location,
        sigma: 0.2,
        dc: [0.45, 0.5, 0.55],
        coefficients: seededCoefficients(17 + i, 45),
      }));
      const eyePosition = [2.5, 1.5, 3];
      const fixture = await buildScene(resources, {
        degree: 3,
        splats: gaussians,
        eye: eyePosition,
        parallel: false,
      });
      const framePixels = await capture(fixture);
      gaussians.forEach(
        ({ position: location, dc, coefficients: shCoefficients }) => {
          const heading = location.map(
            (sample, axis) => sample - eyePosition[axis]
          );
          const expected = rgbBytes(
            evaluateBasis(dc, shCoefficients, 3, heading)
          );
          expectRGB(sampleRGB(fixture, framePixels, location), expected);
        }
      );
      const baseRGB = rgbBytes(gaussians[0].dc);
      const changed = gaussians.some(({ position }) =>
        sampleRGB(fixture, framePixels, position).some(
          (value, channel) => Math.abs(value - baseRGB[channel]) > 20
        )
      );
      expect(changed).toBe(true);
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'maps the view direction through both tile and actor transforms',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await buildScene(resources, {
        degree: 1,
        splats: ORIGIN_SPLAT,
        eye: [0, 10, 0],
      });
      const midpoint = async () =>
        sampleRGB(fixture, await capture(fixture), [0, 0, 0]);
      const red = rgbBytes(evaluateBasis(VIOLET, RED_ALONG_X, 1, [-1, 0, 0]));
      const blue = rgbBytes(evaluateBasis(VIOLET, RED_ALONG_X, 1, [1, 0, 0]));
      expectRGB(await midpoint(), [128, 0, 128]);

      // Local +X points along world +Y.
      fixture.storage.setPageHarmonicsFrame(fixture.page, INVERSE_Z_ROTATION);
      expectRGB(await midpoint(), red);
      fixture.lookFrom([0, -10, 0]);
      expectRGB(await midpoint(), blue);

      // Moving the rotation to the actor should preserve both views.
      fixture.storage.setPageHarmonicsFrame(fixture.page, IDENTITY_MATRIX);
      fixture.actor.rotateZ(90);
      expectRGB(await midpoint(), blue);
      fixture.lookFrom([0, 10, 0]);
      expectRGB(await midpoint(), red);
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'grows storage without changing directional color',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await buildScene(resources, {
        degree: 1,
        splats: ORIGIN_SPLAT,
        eye: [0, 10, 0],
      });
      const {
        storage: pageStore,
        mapper: pointMapper,
        page: pointPage,
      } = fixture;
      pageStore.setPageHarmonicsFrame(pointPage, INVERSE_Z_ROTATION);
      const initial = await capture(fixture);
      const deviceGeneration = pageStore.getGeneration();
      const surface = pageStore.getHarmonicsBuffer();
      expect(pageStore.grow(3)).toBe(true);
      expect(pageStore.getGeneration()).toBe(deviceGeneration);
      expect(pageStore.getHarmonicsBuffer()).not.toBe(surface);
      expect(pageStore.getPageHarmonicsFrame(pointPage)).toEqual(
        INVERSE_Z_ROTATION
      );
      const updated = await capture(fixture);
      expect(updated.data).toEqual(initial.data);

      // The new page uses the identity frame.
      const added = pageStore.allocatePage();
      expect(added).toBe(1);
      pageStore.setPageOrigin(added, [0, 0, 0.8]);
      pageStore.writeTuples(
        added,
        0,
        packGaussianTuples({
          count: 1,
          positions: [0, 0, 0],
          scales: [0.25, 0.25, 0.25],
          colors: [...VIOLET, 1],
        })
      );
      pageStore.writeHarmonics(
        added,
        0,
        packGaussianHarmonics({
          count: 1,
          degree: 1,
          coefficients: RED_ALONG_X,
        })
      );
      pointMapper.setPreparedPointPages({
        storage: pageStore,
        ranges: Uint32Array.of(pointPage, 0, 1, added, 0, 1),
      });
      const both = await capture(fixture);
      expectRGB(sampleRGB(fixture, both, [0, 0, 0.8]), [128, 0, 128]);
      expectRGB(
        sampleRGB(fixture, both, [0, 0, -0.6]),
        sampleRGB(fixture, initial, [0, 0, -0.6])
      );
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'omits harmonic bindings and shader code at degree zero',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const plain = ORIGIN_SPLAT.map((splat) => ({
        ...splat,
        coefficients: [],
      }));
      const fixture = await buildScene(resources, {
        degree: 0,
        splats: plain,
        eye: [10, 0, 0],
      });
      const gpuDevice = fixture.view.getDevice().getHandle();
      const shaderModules = vi.spyOn(gpuDevice, 'createShaderModule');
      const gpuBuffers = vi.spyOn(gpuDevice, 'createBuffer');
      let referenceFrame;
      try {
        referenceFrame = await capture(fixture);
        expect(
          gpuBuffers.mock.calls.map(([description]) => description.label)
        ).not.toContain('harmonicsFrames');
        for (const [{ code }] of shaderModules.mock.calls) {
          expect(code).not.toMatch(/harmonic/i);
        }
      } finally {
        shaderModules.mockRestore();
        gpuBuffers.mockRestore();
      }
      expectRGB(sampleRGB(fixture, referenceFrame, [0, 0, 0]), [128, 0, 128]);

      const zero = await buildScene(resources, {
        degree: 1,
        splats: ORIGIN_SPLAT.map((splat) => ({
          ...splat,
          coefficients: new Array(9).fill(0),
        })),
        eye: [10, 0, 0],
      });
      expect((await capture(zero)).data).toEqual(referenceFrame.data);
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'clips faint splats without changing the directional color of dense splats',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const dense = {
        position: [0, -0.55, 0],
        sigma: 0.15,
        opacity: 4,
        dc: VIOLET,
        coefficients: RED_ALONG_X,
      };
      const faint = { ...dense, position: [0, 0.55, 0], opacity: 0.05 };
      const scene = await buildScene(gc, {
        degree: 1,
        splats: [dense, faint],
        eye: [10, 0, 0],
      });
      scene.mapper.setUsePowerOpacity(true);
      const sampleFaintRed = async () =>
        sampleRGB(scene, await capture(scene), faint.position)[0];
      expect(await sampleFaintRed()).toBeGreaterThan(0);

      scene.mapper.setAlphaCutoff(0.1);
      const positiveX = await capture(scene);
      expectRGB(
        sampleRGB(scene, positiveX, dense.position),
        rgbBytes(evaluateBasis(VIOLET, RED_ALONG_X, 1, [-1, 0, 0]))
      );
      expect(sampleRGB(scene, positiveX, faint.position)).toEqual([0, 0, 0]);

      scene.lookFrom([-10, 0, 0]);
      const negativeX = await capture(scene);
      expectRGB(
        sampleRGB(scene, negativeX, dense.position),
        rgbBytes(evaluateBasis(VIOLET, RED_ALONG_X, 1, [1, 0, 0]))
      );
      expect(sampleRGB(scene, negativeX, faint.position)).toEqual([0, 0, 0]);
    } finally {
      gc.releaseResources();
    }
  }
);
