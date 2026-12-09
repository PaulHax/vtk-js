import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import macro from 'vtk.js/Sources/macros';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPointSpriteMapper from 'vtk.js/Sources/Rendering/Core/PointSpriteMapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import {
  capture,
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

// 64 pixels across a parallel scale of 1: 32 pixels per unit, the origin on
// the corner of pixels 31 and 32. A point of 8 pixels at (x, y) covers
// pixels 32 + 32x - 4 to 32 + 32x + 3 in each direction.
const SIZE = 64;
const POINT_SIZE = 8;
const BLUE = [0, 0, 255];
const RED = [255, 0, 0];
const GREEN = [0, 255, 0];
const WHITE = [255, 255, 255];
const ALPHAS = [0, 128, 255];
// 8-bit colours blended in 8-bit or 16-bit float targets.
const TOLERANCE = 2;

const PASSES = [
  ['order-independent', () => null],
  ['source-over', () => vtkWebGPUSourceOverTranslucentPass.newInstance()],
];

const pixel = (x) => SIZE / 2 + x * (SIZE / 2);

// What alpha blending of colour over background gives for an alpha byte.
const blend = (colour, alpha, background) =>
  colour.map((channel, i) =>
    Math.round((channel * alpha + background[i] * (255 - alpha)) / 255)
  );

function expectNear(actual, expected, label) {
  const rgb = actual.slice(0, 3);
  expect(
    rgb.every((channel, i) => Math.abs(channel - expected[i]) <= TOLERANCE),
    `${label}: ${rgb} is not within ${TOLERANCE} of ${expected}`
  ).toBe(true);
}

async function createScene(gc, translucentPass) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(
    vtkRenderer.newInstance({ background: BLUE.map((c) => c / 255) })
  );
  renderWindow.addRenderer(renderer);
  const view = await createWebGPUView(gc, renderWindow, SIZE);
  if (translucentPass) {
    gc.registerResource(translucentPass);
    view.setRenderPasses([
      gc.registerResource(
        vtkWebGPUForwardPass.newInstance({ translucentPass })
      ),
    ]);
  }
  lookDownZ(renderer, 1);
  const storage = gc.registerResource(
    vtkWebGPUPointPageStorage.newInstance({ pageTupleCount: 8, pageCount: 4 })
  );
  storage.attachDevice(view.getDevice());
  return { renderWindow, renderer, view, storage };
}

// A page of points given as [x, y, z, r, g, b, a].
function writePage(storage, points) {
  const page = storage.allocatePage();
  storage.setPageOrigin(page, [0, 0, 0]);
  storage.writeTuples(
    page,
    0,
    packPointTuples({
      count: points.length,
      positions: points.flatMap((point) => point.slice(0, 3)),
      colors: points.flatMap((point) => point.slice(3)),
      colorComponents: 4,
    })
  );
  return { page, count: points.length };
}

function addPagedActor(gc, renderer, options = {}) {
  const mapper = gc.registerResource(vtkPointSpriteMapper.newInstance(options));
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);
  return mapper;
}

function prepared(storage, pages, options = {}) {
  return {
    storage,
    ranges: Uint32Array.from(
      pages.flatMap(({ page, count }) => [page, 0, count])
    ),
    rangeAttributes: Float32Array.from(pages.flatMap(() => [POINT_SIZE, 0, 1])),
    ...options,
  };
}

// An unlit red square over the lower half of the view at depth 0, added
// after the points so that it draws after them in the same pass.
function addRedPlane(gc, renderer) {
  const plane = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-1, -1, 0],
      point1: [1, -1, 0],
      point2: [-1, 0, 0],
    })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(plane.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setColor(1, 0, 0);
  actor.getProperty().setLighting(false);
  renderer.addActor(actor);
}

// Green points of alpha 0, 128 and 255 from left to right, in front of the
// blue background in the upper row and in front of the red plane in the
// lower row.
function alphaRows(storage) {
  return writePage(
    storage,
    [0.5, -0.5].flatMap((y) =>
      ALPHAS.map((alpha, i) => [(i - 1) * 0.5, y, 0.5, ...GREEN, alpha])
    )
  );
}

it.skipIf(!__VTK_TEST_WEBGPU__).each(
  PASSES.flatMap(([name, pass]) => [
    [name, false, pass],
    [name, true, pass],
  ])
)(
  'WebGPU blended point pages composite their alpha under the %s pass (circle %s)',
  async (passName, circle, pass) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc, pass());
      const mapper = addPagedActor(gc, scene.renderer, { circle });
      mapper.setPreparedPointPages(
        prepared(scene.storage, [alphaRows(scene.storage)], {
          alphaMode: 'blend',
        })
      );
      addRedPlane(gc, scene.renderer);
      expect(mapper.getIsOpaque()).toBe(false);

      const image = await capture(scene);
      [
        [0.5, BLUE],
        [-0.5, RED],
      ].forEach(([y, background]) =>
        ALPHAS.forEach((alpha, i) => {
          const x = pixel((i - 1) * 0.5);
          const expected = blend(GREEN, alpha, background);
          expectNear(
            rgbaAt(image, x, pixel(y)),
            expected,
            `alpha ${alpha} over ${background}`
          );
          // Alpha 0 draws nothing and hides nothing: the background, and the
          // plane drawn after the points, show unchanged.
          if (alpha === 0) {
            expect(rgbaAt(image, x, pixel(y)).slice(0, 3)).toEqual(background);
          }
          // Round points leave their corners to the background.
          expectNear(
            rgbaAt(image, x - POINT_SIZE / 2, pixel(y) - POINT_SIZE / 2),
            circle ? background : expected,
            `corner of alpha ${alpha} over ${background}`
          );
        })
      );
    } finally {
      gc.releaseResources();
    }
  }
);

// What additive blending of colour, weighted by an alpha byte, gives.
const add = (colour, alpha, background) =>
  colour.map((channel, i) =>
    Math.min(255, Math.round(background[i] + (channel * alpha) / 255))
  );

// The mapper's emissive flag, then the actor's forceOpaque and
// forceTranslucent, decide the pass, as in VTK. Each case gives the colour
// expected at a point of the given alpha in the upper row, over blue, and in
// the lower row, in front of the red plane that is added after the points.
const PRECEDENCE = [
  [
    // Additive in the opaque pass, after the other opaque geometry, without
    // writing depth.
    'emissive blended pages',
    { emissive: true },
    'blend',
    undefined,
    true,
    (alpha, background) => add(GREEN, alpha, background),
  ],
  [
    // Blended over what the opaque pass has drawn so far, writing depth
    // except at alpha 0, so the plane drawn later stays hidden behind them.
    'blended pages of a forceOpaque actor',
    {},
    'blend',
    'opaque',
    true,
    (alpha) => (alpha === 0 ? undefined : blend(GREEN, alpha, BLUE)),
  ],
  [
    'blended pages of a forceTranslucent actor',
    {},
    'blend',
    'translucent',
    false,
    (alpha, background) => blend(GREEN, alpha, background),
  ],
  [
    // Opaque pages ignore their alpha byte in every pass.
    'opaque pages of a forceTranslucent actor',
    {},
    undefined,
    'translucent',
    false,
    () => GREEN,
  ],
  [
    // The actor wins over emissive: an ordinary translucent draw.
    'emissive blended pages of a forceTranslucent actor',
    { emissive: true },
    'blend',
    'translucent',
    false,
    (alpha, background) => blend(GREEN, alpha, background),
  ],
];

it
  .skipIf(!__VTK_TEST_WEBGPU__)
  .each(
    PRECEDENCE.flatMap((precedence) =>
      PASSES.map(([name, pass]) => [
        precedence[0],
        name,
        pass,
        ...precedence.slice(1),
      ])
    )
  )(
  'WebGPU %s draw in the pass VTK chooses under the %s pass',
  async (
    caseName,
    passName,
    pass,
    options,
    alphaMode,
    force,
    opaque,
    expectedAt
  ) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc, pass());
      const mapper = gc.registerResource(
        vtkPointSpriteMapper.newInstance(options)
      );
      const actor = gc.registerResource(vtkActor.newInstance());
      actor.setMapper(mapper);
      actor.setForceOpaque(force === 'opaque');
      actor.setForceTranslucent(force === 'translucent');
      scene.renderer.addActor(actor);
      mapper.setPreparedPointPages(
        prepared(scene.storage, [alphaRows(scene.storage)], { alphaMode })
      );
      addRedPlane(gc, scene.renderer);
      expect(actor.getIsOpaque()).toBe(opaque);

      const image = await capture(scene);
      [
        [0.5, BLUE],
        [-0.5, RED],
      ].forEach(([y, background]) =>
        ALPHAS.forEach((alpha, i) => {
          expectNear(
            rgbaAt(image, pixel((i - 1) * 0.5), pixel(y)),
            expectedAt(alpha, background) ?? background,
            `alpha ${alpha} over ${background}`
          );
        })
      );
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU opaque point pages ignore the alpha byte and draw as before',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc, null);
      const rows = alphaRows(scene.storage);
      const mapper = addPagedActor(gc, scene.renderer);
      mapper.setPreparedPointPages(prepared(scene.storage, [rows]));
      addRedPlane(gc, scene.renderer);
      expect(mapper.getIsOpaque()).toBe(true);

      const image = await capture(scene);
      // Every point is full green and hides the plane drawn after it.
      [0.5, -0.5].forEach((y) =>
        ALPHAS.forEach((alpha, i) =>
          expect(
            rgbaAt(image, pixel((i - 1) * 0.5), pixel(y)).slice(0, 3)
          ).toEqual(GREEN)
        )
      );

      mapper.setPreparedPointPages(
        prepared(scene.storage, [rows], { alphaMode: 'opaque' })
      );
      expect((await capture(scene)).data).toEqual(image.data);

      // Blending and then returning to opaque draws the same image again.
      mapper.setPreparedPointPages(
        prepared(scene.storage, [rows], { alphaMode: 'blend' })
      );
      expect((await capture(scene)).data).not.toEqual(image.data);
      mapper.setPreparedPointPages(prepared(scene.storage, [rows]));
      expect((await capture(scene)).data).toEqual(image.data);

      const errors = [];
      macro.setLoggerFunction('error', (...args) =>
        errors.push(args.join(' '))
      );
      try {
        mapper.setPreparedPointPages(
          prepared(scene.storage, [rows], {
            rangeOpacities: Float32Array.of(0.5),
          })
        );
        await capture(scene);
        expect(errors.join()).toContain("alphaMode 'blend'");
        mapper.setPreparedPointPages(
          prepared(scene.storage, [rows], { alphaMode: 'mask' })
        );
        await capture(scene);
        expect(errors.join()).toContain("'opaque' or 'blend'");
      } finally {
        macro.setLoggerFunction('error', console.error);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each(PASSES)(
  'WebGPU opaque and blended mappers share a storage under the %s pass',
  async (passName, pass) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc, pass());
      const opaque = writePage(scene.storage, [
        [0, 0, 0.25, ...WHITE, 255],
        [0.5, 0, 0.25, ...WHITE, 255],
      ]);
      const translucent = writePage(scene.storage, [
        [0, 0, 0.5, ...GREEN, 128],
        [0.5, 0, 0, ...GREEN, 255],
      ]);
      const blended = addPagedActor(gc, scene.renderer);
      blended.setPreparedPointPages(
        prepared(scene.storage, [translucent], { alphaMode: 'blend' })
      );
      const solid = addPagedActor(gc, scene.renderer);
      solid.setPreparedPointPages(prepared(scene.storage, [opaque]));
      expect(solid.getIsOpaque()).toBe(true);
      expect(blended.getIsOpaque()).toBe(false);

      const image = await capture(scene);
      // The white point shows through the translucent green one in front.
      expectNear(
        rgbaAt(image, pixel(0), pixel(0)),
        blend(GREEN, 128, WHITE),
        'green in front of white'
      );
      // The opaque white point writes depth and hides the green one behind.
      expect(rgbaAt(image, pixel(0.5), pixel(0)).slice(0, 3)).toEqual(WHITE);
    } finally {
      gc.releaseResources();
    }
  }
);

// Pixels in the 24 by 24 window around the center, which a 32-pixel point at
// the origin covers, counted by the reference colour they are near. The
// window is aligned to the 4 by 4 dither cells.
function windowCounts(image, references) {
  const counts = new Array(references.length + 1).fill(0);
  for (let y = 20; y < 44; y++) {
    for (let x = 20; x < 44; x++) {
      const rgb = rgbaAt(image, x, y);
      const match = references.findIndex((reference) =>
        reference.every((c, i) => Math.abs(c - rgb[i]) <= TOLERANCE)
      );
      counts[match < 0 ? references.length : match] += 1;
    }
  }
  return counts;
}

it.skipIf(!__VTK_TEST_WEBGPU__).each(PASSES)(
  'WebGPU blended point pages fade by dither and by range opacity under the %s pass',
  async (passName, pass) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc, pass());
      const point = writePage(scene.storage, [[0, 0, 0, ...GREEN, 255]]);
      const mapper = addPagedActor(gc, scene.renderer);
      const show = (fade, rangeOpacities) =>
        mapper.setPreparedPointPages({
          storage: scene.storage,
          ranges: Uint32Array.of(point.page, 0, 1),
          rangeAttributes: Float32Array.of(32, 0, fade),
          alphaMode: 'blend',
          ...(rangeOpacities ? { rangeOpacities } : {}),
        });

      show(1);
      expect(windowCounts(await capture(scene), [GREEN])).toEqual([576, 0]);

      show(0.5);
      expect(windowCounts(await capture(scene), [GREEN, BLUE])).toEqual([
        288, 288, 0,
      ]);

      show(1, Float32Array.of(0.5));
      expect(
        windowCounts(await capture(scene), [blend(GREEN, 127.5, BLUE)])
      ).toEqual([576, 0]);

      show(1, Float32Array.of(0));
      expect(windowCounts(await capture(scene), [BLUE])).toEqual([576, 0]);
    } finally {
      gc.releaseResources();
    }
  }
);
