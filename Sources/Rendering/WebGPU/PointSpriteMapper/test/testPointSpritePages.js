import { expect, it, vi } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import macro from 'vtk.js/Sources/macros';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPointSpriteMapper from 'vtk.js/Sources/Rendering/Core/PointSpriteMapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import {
  capture,
  countLitPixels,
  createWebGPUView,
  replaceDevice,
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkWebGPUPointPageStorage, {
  packPointTuples,
} from 'vtk.js/Sources/Rendering/WebGPU/PointPageStorage';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 96;
const NODE_POINTS = 24;
const PAGE_TUPLES = 32;

// Six octree-like nodes of 24 points each. Every coordinate is a multiple of
// a power of two small enough that the per-actor path, which recentres
// positions on their bounds, and the page path compute the same floats.
// Every point has its own depth, so the nearest point wins wherever points
// overlap, whatever the draw order.
const NODES = Array.from({ length: 6 }, (_, node) => {
  const origin = [
    ((node % 3) - 1) * 0.75,
    (Math.floor(node / 3) - 0.5) * 0.75,
    0,
  ];
  const positions = [];
  const colors = [];
  for (let i = 0; i < NODE_POINTS; i++) {
    positions.push(
      ((i % 6) - 2.5) / 16,
      (Math.floor(i / 6) - 1.5) / 16,
      (node * NODE_POINTS + i) / 256 - 0.25
    );
    colors.push(
      (40 + node * 37 + i * 5) % 256,
      (200 + node * 53 + i * 11) % 256,
      (90 + node * 71 + i * 3) % 256
    );
  }
  return { origin, positions, colors };
});

async function createView(gc) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(
    vtkRenderer.newInstance({ background: [0, 0, 0] })
  );
  renderWindow.addRenderer(renderer);
  const view = await createWebGPUView(gc, renderWindow, SIZE);
  const camera = renderer.getActiveCamera();
  camera.setFocalPoint(0, 0, 0);
  camera.setPosition(0, 0, 5);
  camera.setClippingRange(0.5, 50);
  return { renderWindow, renderer, view, camera };
}

// One actor, poly data and sprite mapper per node, as a streaming client
// builds them without pages.
function addNodeActors(gc, renderer) {
  return NODES.map(({ origin, positions, colors }) => {
    const polyData = gc.registerResource(vtkPolyData.newInstance());
    polyData.getPoints().setData(Float32Array.from(positions), 3);
    polyData.getPointData().setScalars(
      vtkDataArray.newInstance({
        name: 'RGB',
        numberOfComponents: 3,
        values: Uint8Array.from(colors),
      })
    );
    const mapper = gc.registerResource(
      vtkPointSpriteMapper.newInstance({ scaleFactor: 0 })
    );
    mapper.setInputData(polyData);
    const actor = gc.registerResource(vtkActor.newInstance());
    actor.setMapper(mapper);
    actor.setForceOpaque(true);
    actor.setPosition(...origin);
    renderer.addActor(actor);
    return actor;
  });
}

function writeNode(storage, page, { positions, colors }) {
  storage.writeTuples(
    page,
    0,
    packPointTuples({
      count: NODE_POINTS,
      positions,
      colors,
      colorComponents: 3,
    })
  );
}

// Every node in its own page of one point page storage.
function createStorage(gc, view) {
  const storage = gc.registerResource(
    vtkWebGPUPointPageStorage.newInstance({
      pageTupleCount: PAGE_TUPLES,
      pageCount: NODES.length,
    })
  );
  storage.attachDevice(view.getDevice());
  const pages = NODES.map((node) => {
    const page = storage.allocatePage();
    storage.setPageOrigin(page, node.origin);
    writeNode(storage, page, node);
    return page;
  });
  return { storage, pages };
}

function addPagedActor(gc, renderer, options = {}) {
  const mapper = gc.registerResource(vtkPointSpriteMapper.newInstance(options));
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);
  return { actor, mapper };
}

// Ranges and rows for nodes given as [node, count, pointSize, worldSize].
function pagesFor(storage, pages, nodes, fade = () => 1) {
  return {
    storage,
    ranges: Uint32Array.from(
      nodes.flatMap(([node, count]) => [pages[node], 0, count])
    ),
    rangeAttributes: Float32Array.from(
      nodes.flatMap(([node, , pointSize, worldSize]) => [
        pointSize,
        worldSize,
        fade(node),
      ])
    ),
  };
}

const bytesOf = (data, offset = 0, size = undefined) =>
  ArrayBuffer.isView(data)
    ? (size ?? data.length - offset) * data.BYTES_PER_ELEMENT
    : (size ?? data.byteLength - offset);

// Captures an image inside a validation error scope, recording the bytes
// written to and the buffers created on the device, keyed by buffer label.
async function captureChecked(scene) {
  const device = scene.view.getDevice().getHandle();
  const write = vi.spyOn(device.queue, 'writeBuffer');
  const create = vi.spyOn(device, 'createBuffer');
  try {
    device.pushErrorScope('validation');
    const image = await capture(scene);
    expect(await device.popErrorScope()).toBeNull();
    const written = {};
    for (const [buffer, , data, offset, size] of write.mock.calls) {
      written[buffer.label] =
        (written[buffer.label] ?? 0) + bytesOf(data, offset, size);
    }
    const created = create.mock.calls.map(([descriptor]) => descriptor.label);
    return { image, written, created };
  } finally {
    write.mockRestore();
    create.mockRestore();
  }
}

// Renders the node actors, configured per node, then the same nodes drawn
// by one paged mapper, and returns both images.
async function renderBoth(gc, scene, nodes, { circle = false } = {}) {
  const actors = addNodeActors(gc, scene.renderer);
  nodes.forEach(([node, count, pointSize, worldSize]) => {
    const mapper = actors[node].getMapper();
    mapper.setCircle(circle);
    mapper.setWorldSize(worldSize);
    mapper.setMaximumPointCount(count);
    actors[node].getProperty().setPointSize(pointSize);
  });
  actors.forEach((actor, node) =>
    actor.setVisibility(nodes.some(([shown]) => shown === node))
  );
  const reference = (await captureChecked(scene)).image;
  actors.forEach((actor) => scene.renderer.removeActor(actor));

  const { storage, pages } = createStorage(gc, scene.view);
  const { actor, mapper } = addPagedActor(gc, scene.renderer, { circle });
  mapper.setPreparedPointPages(pagesFor(storage, pages, nodes));
  const paged = (await captureChecked(scene)).image;
  scene.renderer.removeActor(actor);
  return { reference, paged };
}

const PIXEL_SIZES = [
  [0, NODE_POINTS, 2, 0],
  [1, 17, 3, 0],
  [2, NODE_POINTS, 4, 0],
  [3, 9, 5, 0],
  [4, NODE_POINTS, 6, 0],
  [5, NODE_POINTS, 7, 0],
];
// World sizes of about 2 to 6 pixels, floored at a few pixels for some.
const WORLD_SIZES = [
  [0, NODE_POINTS, 1, 1 / 16],
  [1, NODE_POINTS, 1, 3 / 32],
  [2, 20, 4, 1 / 32],
  [3, NODE_POINTS, 1, 1 / 8],
  [4, NODE_POINTS, 2, 5 / 32],
  [5, 12, 1, 3 / 16],
];

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['square pixel-sized', PIXEL_SIZES, false],
  ['round pixel-sized', PIXEL_SIZES, true],
  ['square world-sized', WORLD_SIZES, false],
  ['round world-sized', WORLD_SIZES, true],
  [
    'pixel- and world-sized',
    [...PIXEL_SIZES.slice(0, 3), ...WORLD_SIZES.slice(3)],
    true,
  ],
])(
  'WebGPU paged %s sprites match one actor per range pixel for pixel',
  async (name, nodes, circle) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createView(gc);
      const { reference, paged } = await renderBoth(gc, scene, nodes, {
        circle,
      });
      expect(countLitPixels(reference)).toBeGreaterThan(300);
      expect(paged.data).toEqual(reference.data);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU paged one-pixel sprites match one actor per range, and two mappers share a storage',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createView(gc);
      const small = [0, 1, 2].map((node) => [node, NODE_POINTS, 1, 0]);
      const large = [3, 4, 5].map((node) => [node, NODE_POINTS, 4, 0]);
      const onePixel = await renderBoth(gc, scene, small);
      expect(countLitPixels(onePixel.reference)).toBe(3 * NODE_POINTS);
      expect(onePixel.paged.data).toEqual(onePixel.reference.data);
      // Two pixels are too many for a point primitive.
      const twoPixels = await renderBoth(gc, scene, [[0, NODE_POINTS, 2, 0]]);
      expect(twoPixels.paged.data).toEqual(twoPixels.reference.data);

      // One mapper draws the one-pixel nodes, another the larger ones, both
      // from the same storage.
      const actors = addNodeActors(gc, scene.renderer);
      [...small, ...large].forEach(([node, , pointSize]) =>
        actors[node].getProperty().setPointSize(pointSize)
      );
      const reference = (await captureChecked(scene)).image;
      actors.forEach((actor) => scene.renderer.removeActor(actor));
      const { storage, pages } = createStorage(gc, scene.view);
      addPagedActor(gc, scene.renderer).mapper.setPreparedPointPages(
        pagesFor(storage, pages, small)
      );
      addPagedActor(gc, scene.renderer).mapper.setPreparedPointPages(
        pagesFor(storage, pages, large)
      );
      const shared = await captureChecked(scene);
      expect(shared.image.data).toEqual(reference.data);
      expect(shared.written.pointPages ?? 0).toBe(0);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU camera moves, recentring and range changes upload no point tuples',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createView(gc);
      const { storage, pages } = createStorage(gc, scene.view);
      const { mapper } = addPagedActor(gc, scene.renderer);
      mapper.setPreparedPointPages(pagesFor(storage, pages, PIXEL_SIZES));
      const first = await captureChecked(scene);
      expect(first.created).toContain('pageRows');
      expect(first.written.pointPages ?? 0).toBe(0);
      const reference = first.image;

      // A small orbit draws a different image from the same pages.
      scene.camera.setPosition(0.5, 0.25, 5);
      const orbit = await captureChecked(scene);
      expect(orbit.written.pointPages ?? 0).toBe(0);
      expect(orbit.written.pageRows ?? 0).toBe(0);
      expect(orbit.created).not.toContain('pointPages');
      expect(orbit.image.data).not.toEqual(reference.data);

      // Far from the origin the stabilized center moves with the camera and
      // only the page translations are uploaded.
      const far = 5e6;
      NODES.forEach(({ origin }, node) =>
        storage.setPageOrigin(pages[node], [far + origin[0], origin[1], 0])
      );
      scene.camera.setFocalPoint(far, 0, 0);
      scene.camera.setPosition(far, 0, 5);
      const recentred = await captureChecked(scene);
      expect(recentred.written.pointPages ?? 0).toBe(0);
      expect(recentred.written.pageRows ?? 0).toBe(0);
      expect(recentred.written.pageOffsets).toBe(NODES.length * 16);
      expect(recentred.image.data).toEqual(reference.data);

      // Showing fewer nodes, and fewer points of a node, replaces the rows
      // and uploads no tuples.
      mapper.setPreparedPointPages(
        pagesFor(storage, pages, [
          [0, NODE_POINTS, 2, 0],
          [4, 5, 6, 0],
        ])
      );
      const fewer = await captureChecked(scene);
      expect(fewer.written.pointPages ?? 0).toBe(0);
      expect(fewer.written.pageRows).toBe(NODES.length * 16);
      expect(fewer.created).not.toContain('pointPages');
      expect(fewer.created).not.toContain('pageRows');
      expect(countLitPixels(fewer.image)).toBeGreaterThan(0);
      expect(countLitPixels(fewer.image)).toBeLessThan(
        countLitPixels(reference)
      );

      // The same rows in a new array upload nothing at all.
      mapper.setPreparedPointPages(
        pagesFor(storage, pages, [
          [0, NODE_POINTS, 2, 0],
          [4, 5, 6, 0],
        ])
      );
      const same = await captureChecked(scene);
      expect(same.written).toEqual({});
      expect(same.image.data).toEqual(fewer.image.data);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU paged sprites draw opaque with depth and reject conflicting rows',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createView(gc);
      const { storage, pages } = createStorage(gc, scene.view);
      const { mapper } = addPagedActor(gc, scene.renderer);
      mapper.setPreparedPointPages(
        pagesFor(storage, pages, [[1, NODE_POINTS, 6, 0]])
      );
      expect(mapper.getIsOpaque()).toBe(true);
      const isGreen = ([r, g, b]) => r === 0 && g === 255 && b === 0;

      // A green unlit plane between the depths of node 1's lower and upper
      // two rows of points, which lie about 3 px below and above its center
      // at (48, 34.5) and are 6 px wide: the upper rows hide the plane, the
      // plane hides the lower rows.
      const [x, y] = NODES[1].origin;
      const plane = gc.registerResource(
        vtkPlaneSource.newInstance({
          origin: [x - 0.25, y - 0.25, 0],
          point1: [x + 0.25, y - 0.25, 0],
          point2: [x - 0.25, y + 0.25, 0],
        })
      );
      const planeMapper = gc.registerResource(vtkMapper.newInstance());
      planeMapper.setInputConnection(plane.getOutputPort());
      const occluder = gc.registerResource(vtkActor.newInstance());
      occluder.setMapper(planeMapper);
      occluder.getProperty().setColor(0, 1, 0);
      occluder.getProperty().setLighting(false);
      occluder.setPosition(0, 0, (NODE_POINTS + 11.5) / 256 - 0.25);
      scene.renderer.addActor(occluder);
      const { image } = await captureChecked(scene);
      const upper = (picture) => rgbaAt(picture, SIZE / 2, 38);
      const lower = (picture) => rgbaAt(picture, SIZE / 2, 31);
      expect(isGreen(upper(image))).toBe(false);
      expect(countLitPixels({ data: Uint8Array.from(upper(image)) })).toBe(1);
      expect(isGreen(lower(image))).toBe(true);

      const errors = [];
      macro.setLoggerFunction('error', (...args) =>
        errors.push(args.join(' '))
      );
      try {
        mapper.setPreparedPointPages({
          storage,
          ranges: Uint32Array.of(pages[1], 0, 8, pages[1], 8, 16),
          rangeAttributes: Float32Array.of(6, 0, 1, 5, 0, 1),
        });
        const conflict = await captureChecked(scene);
        expect(errors.join()).toContain('share a page');
        expect(isGreen(upper(conflict.image))).toBe(true);
      } finally {
        macro.setLoggerFunction('error', console.error);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU point pages without a buffer draw nothing until they are rewritten',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createView(gc);
      // Points of a page that was never written would be black.
      scene.renderer.setBackground(0.25, 0.5, 0.75);
      const empty = (await captureChecked(scene)).image;
      const { storage, pages } = createStorage(gc, scene.view);
      const { mapper } = addPagedActor(gc, scene.renderer);
      mapper.setPreparedPointPages(pagesFor(storage, pages, PIXEL_SIZES));
      const drawn = (await captureChecked(scene)).image;
      expect(drawn.data).not.toEqual(empty.data);

      storage.releaseGraphicsResources();
      const released = await captureChecked(scene);
      expect(released.image.data).toEqual(empty.data);
      expect(released.created).not.toContain('pointPages');

      storage.attachDevice(scene.view.getDevice());
      NODES.forEach((node, index) => writeNode(storage, pages[index], node));
      mapper.setPreparedPointPages(pagesFor(storage, pages, PIXEL_SIZES));
      expect((await captureChecked(scene)).image.data).toEqual(drawn.data);

      const errors = [];
      macro.setLoggerFunction('error', (...args) =>
        errors.push(args.join(' '))
      );
      try {
        mapper.setPreparedPointPages({
          storage,
          ranges: Float32Array.of(pages[0], 0, NODE_POINTS),
          rangeAttributes: Float32Array.of(2, 0, 1),
        });
        const rejected = await captureChecked(scene);
        expect(errors.join()).toContain('require Uint32');
        expect(rejected.image.data).toEqual(empty.data);
      } finally {
        macro.setLoggerFunction('error', console.error);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'draws the input again after point pages that never had a buffer',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createView(gc);
      const [{ positions, colors }] = NODES;
      const polyData = gc.registerResource(vtkPolyData.newInstance());
      polyData.getPoints().setData(Float32Array.from(positions), 3);
      polyData.getPointData().addArray(
        vtkDataArray.newInstance({
          name: 'direct',
          numberOfComponents: 4,
          values: Float32Array.from({ length: NODE_POINTS * 4 }, (_, i) =>
            i % 4 === 3 ? 1 : colors[Math.floor(i / 4) * 3 + (i % 4)] / 255
          ),
        })
      );
      const { mapper } = addPagedActor(gc, scene.renderer);
      mapper.setInputData(polyData);
      mapper.setDirectColorArray('direct');
      const drawn = (await captureChecked(scene)).image;
      expect(countLitPixels(drawn)).toBeGreaterThan(0);

      const storage = gc.registerResource(
        vtkWebGPUPointPageStorage.newInstance({ pageTupleCount: PAGE_TUPLES })
      );
      const page = storage.allocatePage();
      mapper.setPreparedPointPages({
        storage,
        ranges: Uint32Array.of(page, 0, NODE_POINTS),
      });
      expect(countLitPixels((await captureChecked(scene)).image)).toBe(0);

      mapper.setPreparedPointPages(null);
      expect((await captureChecked(scene)).image.data).toEqual(drawn.data);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'draws sprites again only after pages reach the replacement device',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await createView(resources);
      fixture.renderer.setBackground(0.25, 0.5, 0.75);
      const background = (await captureChecked(fixture)).image;
      const { storage: pageStore, pages } = createStorage(
        resources,
        fixture.view
      );
      const { mapper: pointMapper } = addPagedActor(
        resources,
        fixture.renderer,
        { circle: true }
      );
      pointMapper.setPreparedPointPages(
        pagesFor(
          pageStore,
          pages,
          [...PIXEL_SIZES.slice(0, 3), ...WORLD_SIZES.slice(3)],
          (node) => (node === 2 ? 0.5 : 1)
        )
      );
      const beforeLoss = (await captureChecked(fixture)).image;
      expect(beforeLoss.data).not.toEqual(background.data);
      const deviceGeneration = pageStore.getGeneration();

      const previousDevice = fixture.view.getDevice();
      expect((await replaceDevice(fixture)).reason).toBe('destroyed');
      expect(fixture.view.getDevice()).not.toBe(previousDevice);

      const beforeUpload = await captureChecked(fixture);
      expect(beforeUpload.image.data).toEqual(background.data);
      expect(beforeUpload.created).not.toContain('pointPages');
      expect(pageStore.getDevice()).toBe(previousDevice);

      expect(pageStore.attachDevice(fixture.view.getDevice())).toBe(
        deviceGeneration + 1
      );
      NODES.forEach((node, itemIndex) =>
        writeNode(pageStore, pages[itemIndex], node)
      );
      const afterUpload = await captureChecked(fixture);
      expect(afterUpload.created).toContain('pageRows');
      expect(afterUpload.image.data).toEqual(beforeLoss.data);
    } finally {
      resources.releaseResources();
    }
  }
);

// Pixels in the 24 by 24 window around the center, which 32-pixel points at
// the origin cover, counted by colour. The window is aligned to the 4 by 4
// dither cells in both row orders.
function windowColours(image) {
  const counts = {};
  for (let y = 36; y < 60; y++) {
    for (let x = 36; x < 60; x++) {
      const key = rgbaAt(image, x, y).slice(0, 3).join(',');
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return counts;
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU fading ranges dither in the opaque pass, complement each other and write depth',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createView(gc);
      const storage = gc.registerResource(
        vtkWebGPUPointPageStorage.newInstance({
          pageTupleCount: 4,
          pageCount: 2,
        })
      );
      storage.attachDevice(scene.view.getDevice());
      const red = storage.allocatePage();
      const blue = storage.allocatePage();
      const point = (page, z, rgb) =>
        storage.writeTuples(
          page,
          0,
          packPointTuples({
            count: 1,
            positions: [0, 0, z],
            colors: rgb,
            colorComponents: 3,
          })
        );
      point(red, 0, [255, 0, 0]);
      point(blue, 0, [0, 0, 255]);
      const { mapper } = addPagedActor(gc, scene.renderer);
      const show = (...rows) =>
        mapper.setPreparedPointPages({
          storage,
          ranges: Uint32Array.from(rows.flatMap(([page]) => [page, 0, 1])),
          rangeAttributes: Float32Array.from(
            rows.flatMap(([, fade]) => [32, 0, fade])
          ),
        });

      show([red, 1]);
      const full = await captureChecked(scene);
      expect(windowColours(full.image)).toEqual({ '255,0,0': 576 });

      show([red, 0.5]);
      const half = await captureChecked(scene);
      expect(windowColours(half.image)).toEqual({
        '255,0,0': 288,
        '0,0,0': 288,
      });
      expect(half.written.pointPages ?? 0).toBe(0);

      // A range fading in at 0.25 and one fading out at 0.25 - 1 at the same
      // place share no pixel and leave none uncovered.
      show([red, 0.25], [blue, -0.75]);
      expect(windowColours((await captureChecked(scene)).image)).toEqual({
        '255,0,0': 144,
        '0,0,255': 432,
      });

      // The faded red points write depth: the blue points behind them, drawn
      // afterwards, show only through the dither holes.
      point(blue, -0.5, [0, 0, 255]);
      show([red, 0.5], [blue, 1]);
      expect(windowColours((await captureChecked(scene)).image)).toEqual({
        '255,0,0': 288,
        '0,0,255': 288,
      });

      // Back at full fade the mapper draws exactly what it drew before.
      show([red, 1]);
      expect((await captureChecked(scene)).image.data).toEqual(full.image.data);

      const errors = [];
      macro.setLoggerFunction('error', (...args) =>
        errors.push(args.join(' '))
      );
      try {
        show([red, 1.5]);
        await captureChecked(scene);
        expect(errors.join()).toContain('fade in [-1, 1]');
      } finally {
        macro.setLoggerFunction('error', console.error);
      }
    } finally {
      gc.releaseResources();
    }
  }
);
