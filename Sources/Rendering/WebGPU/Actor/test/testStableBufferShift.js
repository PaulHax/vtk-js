import { mat4 } from 'gl-matrix';
import { expect, it, vi } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Glyph';
import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Molecule';
import vtkAnimationMixer from 'vtk.js/Sources/Common/Core/AnimationMixer';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkGlyph3DMapper from 'vtk.js/Sources/Rendering/Core/Glyph3DMapper';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkSphereMapper from 'vtk.js/Sources/Rendering/Core/SphereMapper';
import vtkStickMapper from 'vtk.js/Sources/Rendering/Core/StickMapper';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

async function capture({ renderWindow, view }) {
  const image = view.captureNextImage();
  renderWindow.render();
  return testUtils.getImageDataFromURI(await image);
}

// RGBA at display coordinates, which count rows from the bottom.
function rgbaAt({ data, width, height }, x, y) {
  const index = ((height - 1 - y) * width + x) * 4;
  return Array.from(data.subarray(index, index + 4));
}

const SIZE = 64;
const CENTER = SIZE / 2;
// 2000 km east of the origin, where float32 steps are 0.125 m.
const ORIGIN_X = 2e6;
const LANDMARKS = 5;
// From 1 cm above with a 90 degree view angle the view is 2 cm across.
const ALTITUDE = 0.01;
const PX_PER_M = SIZE / (2 * ALTITUDE);

// Quads of the given half-size centered on (x, y, z), double precision.
function quads(centers, half, z, tcoords) {
  const points = [];
  const cells = [];
  const uv = [];
  centers.forEach(([x, y], i) => {
    points.push(
      x - half,
      y - half,
      z,
      x + half,
      y - half,
      z,
      x + half,
      y + half,
      z,
      x - half,
      y + half,
      z
    );
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    cells.push(4, i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 3);
  });
  const polyData = vtkPolyData.newInstance();
  polyData.getPoints().setData(Float64Array.from(points), 3);
  polyData.getPolys().setData(Uint32Array.from(cells));
  if (tcoords) {
    polyData.getPointData().setTCoords(
      vtkDataArray.newInstance({
        name: 'tcoords',
        numberOfComponents: 2,
        values: Float32Array.from(uv),
      })
    );
  }
  return polyData;
}

function addActor(gc, renderer, polyData, mapperClass = vtkMapper) {
  gc.registerResource(polyData);
  const mapper = gc.registerResource(mapperClass.newInstance());
  mapper.setInputData(polyData);
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  renderer.addActor(actor);
  return actor;
}

async function createView(gc) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(
    vtkRenderer.newInstance({ background: [0, 0, 0] })
  );
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  expect(navigator.gpu, 'the WebGPU job must expose WebGPU').toBeDefined();
  await new Promise((resolve) => {
    const ready = view.onInitialized(() => {
      ready.unsubscribe();
      resolve();
    });
    view.initialize();
  });
  return { renderWindow, renderer, view, camera: renderer.getActiveCamera() };
}

async function createScene(gc) {
  const { renderWindow, renderer, view } = await createView(gc);

  // One-centimetre landmarks a metre apart whose left half is masked out by
  // a texture whose left column is transparent and right column opaque red.
  const centers = Array.from({ length: LANDMARKS }, (_, k) => [
    ORIGIN_X + k,
    0,
  ]);
  const landmarks = addActor(gc, renderer, quads(centers, 0.005, 0, true));
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(2, 2, 1);
  image.getPointData().setScalars(
    vtkDataArray.newInstance({
      numberOfComponents: 4,
      values: Uint8Array.of(
        ...[0, 0, 0, 0, 255, 0, 0, 255],
        ...[0, 0, 0, 0, 255, 0, 0, 255]
      ),
    })
  );
  const texture = gc.registerResource(vtkTexture.newInstance());
  texture.setInputData(image);
  texture.setInterpolate(false);
  const property = landmarks.getProperty();
  property.setDiffuseTexture(texture);
  property.setAlphaMode(1);
  property.setAlphaCutoff(0.5);

  // A blue ground 2 mm below, seen through the masked halves.
  const ground = addActor(
    gc,
    renderer,
    quads([[ORIGIN_X + 2, 0]], 4, -0.002, false)
  );
  ground.getProperty().setColor(0, 0, 1);

  const camera = renderer.getActiveCamera();
  camera.setViewAngle(90);
  camera.setViewUp(0, 1, 0);
  return { renderWindow, renderer, view, camera };
}

function lookDown(camera, x) {
  camera.setFocalPoint(x, 0, 0);
  camera.setPosition(x, 0, ALTITUDE);
  camera.setClippingRange(0.001, 0.02);
}

// Vertex buffers created or written while run() executes.
async function vertexUploads(view, run) {
  const device = view.getDevice().getHandle();
  /* eslint-disable no-undef */
  const isVertex = (usage) => (usage & GPUBufferUsage.VERTEX) !== 0;
  /* eslint-enable no-undef */
  const create = vi.spyOn(device, 'createBuffer');
  const write = vi.spyOn(device.queue, 'writeBuffer');
  try {
    const result = await run();
    return {
      result,
      created: create.mock.calls.filter(([d]) => isVertex(d.usage)).length,
      written: write.mock.calls.filter(([b]) => isVertex(b.usage)).length,
    };
  } finally {
    create.mockRestore();
    write.mockRestore();
  }
}

const isRed = ([r, g, b]) => r > 200 && g < 40 && b < 40;
const isBlue = ([r, g, b]) => r < 40 && g < 40 && b > 200;

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU recentering at centimetre altitude far from the origin uploads no vertices',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      lookDown(scene.camera, ORIGIN_X);
      const first = await capture(scene);
      expect(rgbaAt(first, CENTER + 4, CENTER)).toSatisfy(isRed);
      expect(rgbaAt(first, CENTER - 4, CENTER)).toSatisfy(isBlue);

      // Each metre step moves the stabilized center. A 2.5 mm offset puts
      // the mask edge 8 px left of the view center.
      const offset = 0.0025;
      const edge = CENTER - offset * PX_PER_M;
      for (let k = 0; k < LANDMARKS; k++) {
        lookDown(scene.camera, ORIGIN_X + k + offset);
        const { result, created, written } = await vertexUploads(
          scene.view,
          () => capture(scene)
        );
        expect({ created, written }, `step ${k}`).toEqual({
          created: 0,
          written: 0,
        });
        expect(rgbaAt(result, edge + 1, CENTER), `step ${k}`).toSatisfy(isRed);
        expect(rgbaAt(result, edge - 2, CENTER), `step ${k}`).toSatisfy(isBlue);
        // The landmark's right edge is 0.5 cm right of its center.
        const right = edge + 0.005 * PX_PER_M;
        expect(rgbaAt(result, right - 2, CENTER), `step ${k}`).toSatisfy(isRed);
        expect(rgbaAt(result, right + 1, CENTER), `step ${k}`).toSatisfy(
          isBlue
        );
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU rotated actors subtract the stabilized center in world space',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      // A half turn about the middle landmark maps the landmarks onto each
      // other and mirrors their masks: red is now left of each center.
      const [landmarks] = scene.renderer.getActors();
      landmarks.setOrigin(ORIGIN_X + 2, 0, 0);
      landmarks.setOrientation(0, 0, 180);
      const offset = 0.0025;
      const edge = CENTER - offset * PX_PER_M;
      for (const k of [0, 3]) {
        lookDown(scene.camera, ORIGIN_X + k + offset);
        const image = await capture(scene);
        expect(rgbaAt(image, edge - 2, CENTER), `at ${k}`).toSatisfy(isRed);
        expect(rgbaAt(image, edge + 1, CENTER), `at ${k}`).toSatisfy(isBlue);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU sphere and stick mappers draw on their points far from the origin',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createView(gc);
      const xs = [3, 1e7];
      const addPoints = (mapper, y, color) => {
        const polyData = gc.registerResource(vtkPolyData.newInstance());
        polyData
          .getPoints()
          .setData(Float64Array.from(xs.flatMap((x) => [x, y, 0])), 3);
        polyData.getPointData().addArray(
          vtkDataArray.newInstance({
            name: 'orientation',
            numberOfComponents: 3,
            values: Float32Array.from(xs.flatMap(() => [1, 0, 0])),
          })
        );
        polyData.getPointData().addArray(
          vtkDataArray.newInstance({
            name: 'scales',
            numberOfComponents: 2,
            values: Float32Array.from(xs.flatMap(() => [1, 0.25])),
          })
        );
        mapper.setInputData(polyData);
        mapper.setScalarVisibility(false);
        const actor = gc.registerResource(vtkActor.newInstance());
        actor.setMapper(gc.registerResource(mapper));
        actor.getProperty().setColor(...color);
        actor.getProperty().setAmbient(1);
        actor.getProperty().setDiffuse(0);
        scene.renderer.addActor(actor);
      };
      addPoints(vtkSphereMapper.newInstance({ radius: 0.5 }), 0, [1, 0, 0]);
      const stick = vtkStickMapper.newInstance();
      stick.setOrientationArray('orientation');
      stick.setScaleArray('scales');
      addPoints(stick, 1.5, [0, 0, 1]);

      // The buffers get a new center on the way to the second point and back.
      // The points are 16 px to the right of the view center: a point at the
      // center of a stale buffer would be drawn in the place of the other.
      for (const x of [...xs, xs[0]]) {
        lookAt(scene.camera, x - 1, 0.75);
        const image = await capture(scene);
        const column = [-12, 0, 12].map((i) =>
          rgbaAt(image, CENTER + 16, CENTER + i)
        );
        expect(column[0], `sphere at ${x}`).toSatisfy(isRed);
        expect(column[1].slice(0, 3), `gap at ${x}`).toEqual([0, 0, 0]);
        expect(column[2], `stick at ${x}`).toSatisfy(isBlue);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

// A parallel scale of 2 shows 16 px per unit around (x, y).
function lookAt(camera, x, y) {
  camera.setParallelProjection(true);
  camera.setParallelScale(2);
  camera.setFocalPoint(x, y, 0);
  camera.setPosition(x, y, 10);
  camera.setClippingRange(9, 11);
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU moving actors and glyphs uploads no vertices',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createView(gc);
      const { renderer, view } = scene;
      const mesh = addActor(gc, renderer, quads([[ORIGIN_X, 0]], 0.5, 0));
      mesh.getProperty().setColor(1, 0, 0);

      // A glyph source of a millimetre, scaled to the size of the mesh.
      const instances = gc.registerResource(vtkPolyData.newInstance());
      const placeGlyph = (x) =>
        instances.getPoints().setData(Float64Array.of(x, 1.5, 0), 3);
      placeGlyph(ORIGIN_X);
      const glyphs = addActor(gc, renderer, instances, vtkGlyph3DMapper);
      const source = gc.registerResource(quads([[0, 0]], 0.0005, 0));
      glyphs.getMapper().setInputData(source, 1);
      glyphs.getMapper().setScaleFactor(1000);
      glyphs.getProperty().setColor(0, 0, 1);

      lookAt(renderer.getActiveCamera(), ORIGIN_X, 0);
      const first = await capture(scene);
      expect(rgbaAt(first, CENTER, CENTER)).toSatisfy(isRed);
      expect(rgbaAt(first, CENTER, CENTER + 24)).toSatisfy(isBlue);

      const { result, created, written } = await vertexUploads(view, () => {
        mesh.setPosition(1, 0, 0);
        placeGlyph(ORIGIN_X - 1);
        return capture(scene);
      });
      expect({ created, written }).toEqual({ created: 0, written: 0 });
      expect(rgbaAt(result, CENTER + 16, CENTER)).toSatisfy(isRed);
      expect(rgbaAt(result, CENTER, CENTER)).not.toSatisfy(isRed);
      expect(rgbaAt(result, CENTER - 16, CENTER + 24)).toSatisfy(isBlue);
      expect(rgbaAt(result, CENTER, CENTER + 24)).not.toSatisfy(isBlue);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU actors with the same mesh far from the origin share its vertices',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createView(gc);
      lookAt(scene.camera, ORIGIN_X, 0);
      await capture(scene);

      const polyData = quads([[ORIGIN_X, 0]], 0.5, 0);
      const [red, blue] = [0, 1].map(() =>
        addActor(gc, scene.renderer, polyData)
      );
      red.getProperty().setColor(1, 0, 0);
      blue.getProperty().setColor(0, 0, 1);
      blue.setPosition(0, 1.5, 0);
      const { result, created } = await vertexUploads(scene.view, () =>
        capture(scene)
      );
      expect(created).toBe(1);
      expect(rgbaAt(result, CENTER, CENTER)).toSatisfy(isRed);
      expect(rgbaAt(result, CENTER, CENTER + 24)).toSatisfy(isBlue);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU meshes with a point at infinity keep their other points',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createView(gc);
      const polyData = quads([[3, 0]], 0.5, 0);
      polyData.getPoints().insertNextPoint(Infinity, 0, 0);
      const actor = addActor(gc, scene.renderer, polyData);
      actor.getProperty().setColor(1, 0, 0);
      lookAt(scene.renderer.getActiveCamera(), 3, 0);
      expect(rgbaAt(await capture(scene), CENTER, CENTER)).toSatisfy(isRed);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['a parallel camera', () => {}],
  ['a perspective camera', (_, camera) => camera.setParallelProjection(false)],
  [
    'a turned and scaled actor',
    (actor) => {
      actor.setScale(0.5, 0.8, 1);
      actor.setOrientation(20, 30, 40);
    },
  ],
  ['a flat actor', (actor) => actor.setScale(1, 1, 0)],
])(
  'WebGPU meshes with a far point are drawn like meshes without it, with %s',
  async (_, setup) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const centers = [];
      for (let i = 0; i < 16; i++) {
        centers.push([(i % 4) - 1, Math.floor(i / 4) - 1]);
      }
      const images = [];
      for (const far of [0, 1e7]) {
        const scene = await createView(gc);
        const polyData = quads(centers, 0.3, 0);
        // no cell uses this point
        polyData.getPoints().insertNextPoint(far, far, far);
        const actor = addActor(gc, scene.renderer, polyData);
        actor.getProperty().setColor(1, 0, 0);
        lookAt(scene.camera, 0, 0);
        setup(actor, scene.camera);
        images.push(await capture(scene));
      }
      expect(rgbaAt(images[0], CENTER, CENTER)).toSatisfy(isRed);
      expect(images[1].data).toEqual(images[0].data);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU meshes much larger than the view upload vertices only for distant views',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createView(gc);
      const polyData = quads(
        [
          [0, 0],
          [100, 0],
          [1e8, 0],
        ],
        0.5,
        0
      );
      const actor = addActor(gc, scene.renderer, polyData);
      actor.getProperty().setColor(1, 0, 0);
      lookAt(scene.camera, 0, 0);
      await capture(scene);

      // Both steps move the stabilized center.
      for (const [x, uploads] of [
        [100, 0],
        [1e8, 1],
      ]) {
        lookAt(scene.camera, x, 0);
        const { result, created } = await vertexUploads(scene.view, () =>
          capture(scene)
        );
        expect(created, `at ${x}`).toBe(uploads);
        // The quad is 16 px wide.
        const row = [-9, -8, 7, 8].map((i) =>
          isRed(rgbaAt(result, CENTER + i, CENTER))
        );
        expect(row, `at ${x}`).toEqual([false, true, true, false]);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU skinned meshes follow their joints',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createView(gc);
      const { camera } = scene;
      const polyData = quads(
        [
          [3, 0],
          [100, 0],
        ],
        0.5,
        0
      );
      const addAttribute = (name, values) =>
        polyData
          .getPointData()
          .addArray(
            vtkDataArray.newInstance({ name, numberOfComponents: 4, values })
          );
      const count = polyData.getNumberOfPoints() * 4;
      addAttribute('JOINTS_0', new Uint16Array(count));
      addAttribute(
        'WEIGHTS_0',
        Float32Array.from({ length: count }, (_, i) => (i % 4 ? 0 : 1))
      );
      const actor = addActor(gc, scene.renderer, polyData);
      actor.getProperty().setColor(1, 0, 0);

      // The joint makes a quarter turn about the origin.
      const mixer = gc.registerResource(vtkAnimationMixer.newInstance());
      mixer.setScene({
        actors: new Map([['mesh', actor]]),
        nodeTransforms: new Map([
          [
            'joint',
            { localMatrix: mat4.fromZRotation(mat4.create(), Math.PI / 2) },
          ],
        ]),
        skins: new Map([
          [
            'mesh',
            { jointNodeIds: ['joint'], inverseBindMatrices: [mat4.create()] },
          ],
        ]),
      });
      mixer.bindActor(actor);
      mixer.tick(0);

      lookAt(camera, 0, 3);
      expect(rgbaAt(await capture(scene), CENTER, CENTER)).toSatisfy(isRed);
      // This far away the renderer moves its stabilized center.
      lookAt(camera, 0, 100);
      expect(rgbaAt(await capture(scene), CENTER, CENTER)).toSatisfy(isRed);
      // Nothing is left where the points are without the joint.
      lookAt(camera, 3, 0);
      expect(rgbaAt(await capture(scene), CENTER, CENTER)).not.toSatisfy(isRed);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU sphere buffers tell the time of the points from the shift',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createView(gc);
      const addSpheres = (radius, xs) => {
        const polyData = vtkPolyData.newInstance();
        polyData
          .getPoints()
          .setData(Float64Array.from(xs.flatMap((x) => [x, 0, 0])), 3);
        const actor = addActor(gc, scene.renderer, polyData, vtkSphereMapper);
        actor.getMapper().setRadius(radius);
        actor.getProperty().setColor(1, 0, 0);
        actor.getProperty().setAmbient(1);
        actor.getProperty().setDiffuse(0);
        return polyData.getPoints();
      };
      // Shifts of 11000000.5 and 1000000.5. The time of the second points is
      // that of the first with a 1 behind it, so both pairs have the same
      // digits.
      const [x, y] = [-11000000.5, -1000000.5];
      const first = addSpheres(0.5, [x]);
      const second = addSpheres(0.6, [y - 1, y + 1]);
      while (second.getMTime() < 10 * first.getMTime() + 1) {
        second.modified();
      }

      lookAt(scene.camera, x, 0);
      expect(rgbaAt(await capture(scene), CENTER, CENTER)).toSatisfy(isRed);
      lookAt(scene.camera, y, 0);
      const image = await capture(scene);
      expect(rgbaAt(image, CENTER - 16, CENTER)).toSatisfy(isRed);
      expect(rgbaAt(image, CENTER + 16, CENTER)).toSatisfy(isRed);
      expect(rgbaAt(image, CENTER, CENTER)).not.toSatisfy(isRed);
    } finally {
      gc.releaseResources();
    }
  }
);
