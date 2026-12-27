import { expect, it } from 'vitest';
import { mat4 } from 'gl-matrix';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import * as macro from 'vtk.js/Sources/macros';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkLight from 'vtk.js/Sources/Rendering/Core/Light';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import testUtils, {
  centerPixel,
  pixelAt,
} from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 32;

const RED = [255, 0, 0];
const GREEN = [0, 255, 0];
const YELLOW = [255, 255, 0];
const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];

// A white diffuse plane facing a parallel camera, with a function that
// renders a frame and returns the RGBA at the center of the view.
async function createScene(gc, newRenderer = vtkRenderer.newInstance) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(newRenderer({ background: [0, 0, 1] }));
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);

  const source = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-2, -2, 0],
      point1: [2, -2, 0],
      point2: [-2, 2, 0],
    })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  const property = actor.getProperty();
  property.setColor(1, 1, 1);
  property.setAmbient(0);
  property.setDiffuse(1);
  property.setSpecular(0);
  renderer.addActor(actor);

  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(1);
  camera.setFocalPoint(0, 0, 0);
  camera.setPosition(0, 0, 4);
  camera.setClippingRange(1, 8);

  const renderImage = async () => {
    const image = view.captureNextImage();
    renderWindow.render();
    return testUtils.getImageDataFromURI(await image);
  };
  const renderCenter = async () => centerPixel(await renderImage());
  return { renderer, actor, camera, renderImage, renderCenter };
}

// A light in front of the plane, shining straight at it
function createLight(rgb) {
  const light = vtkLight.newInstance();
  light.setLightTypeToSceneLight();
  light.setPosition(0, 0, 4);
  light.setFocalPoint(0, 0, 0);
  light.setColor(...rgb.map((c) => c / 255));
  return light;
}

// The world point that a positional light of the tests below sits above,
// and the pixels that show that point and the opposite one while the view
// up of the camera is +y. A view up of -y swaps the two pixels.
const LIT_WC = [0.6, 0.6, 0];
const LIT_PIXEL = [25, 6];
const OPPOSITE_PIXEL = [6, 25];

function createPositionalLight(position) {
  const light = vtkLight.newInstance();
  light.setPositional(true);
  light.setConeAngle(90);
  light.setPosition(...position);
  light.setFocalPoint(position[0], position[1], 0);
  return light;
}

// Renders a frame and checks which of the two pixels the light is above
async function expectLitAt(scene, litPixel, darkPixel) {
  const image = await scene.renderImage();
  const lit = pixelAt(image, ...litPixel)[0];
  const dark = pixelAt(image, ...darkPixel)[0];
  expect(lit, `lit pixel ${lit}, dark pixel ${dark}`).toBeGreaterThan(240);
  expect(dark, `lit pixel ${lit}, dark pixel ${dark}`).toBeLessThan(80);
}

// Three frames in a row, so frames that follow a change draw the same.
async function expectCenter(scene, expected) {
  for (let frame = 0; frame < 3; frame++) {
    const actual = await scene.renderCenter();
    expected.forEach((channel, i) => {
      expect(
        Math.abs(actual[i] - channel),
        `${actual} expected ${expected}`
      ).toBeLessThanOrEqual(4);
    });
  }
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU meshes follow edited, added, switched and removed lights',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const first = createLight(RED);
      scene.renderer.addLight(first);
      await expectCenter(scene, RED);

      first.setColor(0, 1, 0);
      await expectCenter(scene, GREEN);

      const second = createLight(RED);
      scene.renderer.addLight(second);
      await expectCenter(scene, YELLOW);

      // Dim, so that a light that is counted twice shows
      second.setIntensity(0.4);
      first.setSwitch(false);
      await expectCenter(scene, [102, 0, 0]);

      first.setSwitch(true);
      await expectCenter(scene, [102, 255, 0]);

      scene.renderer.removeLight(first);
      await expectCenter(scene, [102, 0, 0]);

      second.setColor(1, 1, 1);
      await expectCenter(scene, [102, 102, 102]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU meshes are lit by what the light getters of an application return',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const newRenderer = macro.newInstance((publicAPI, model, values) => {
        vtkRenderer.extend(publicAPI, model, values);
        const { getLights } = publicAPI;
        publicAPI.getLights = () => getLights().slice(1);
      });
      const newLight = macro.newInstance((publicAPI, model, values) => {
        vtkLight.extend(publicAPI, model, values);
        publicAPI.getColor = () => [0, 0.8, 0];
      });
      const scene = await createScene(gc, newRenderer);
      scene.renderer.addLight(createLight(RED));
      const light = newLight({ position: [0, 0, 4], focalPoint: [0, 0, 0] });
      light.setLightTypeToSceneLight();
      scene.renderer.addLight(light);
      await expectCenter(scene, [0, 204, 0]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU positional scene light stays in place when the camera turns',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const light = createPositionalLight([LIT_WC[0], LIT_WC[1], 0.3]);
      scene.renderer.addLight(light);
      await expectLitAt(scene, LIT_PIXEL, OPPOSITE_PIXEL);

      scene.camera.setViewUp(0, -1, 0);
      await expectLitAt(scene, OPPOSITE_PIXEL, LIT_PIXEL);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU light is placed by its transform matrix',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const light = createPositionalLight([0, 0, 0.3]);
      light.setTransformMatrix(mat4.fromTranslation(mat4.create(), LIT_WC));
      scene.renderer.addLight(light);
      await expectLitAt(scene, LIT_PIXEL, OPPOSITE_PIXEL);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU light is turned by its transform matrix',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const light = createLight(WHITE);
      light.setPosition(4, 0, 4);
      scene.renderer.addLight(light);
      await expectCenter(scene, [180, 180, 180]);

      // Turned the wrong way, the light would shine along the plane
      light.setTransformMatrix(mat4.fromYRotation(mat4.create(), -Math.PI / 4));
      await expectCenter(scene, WHITE);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU spot light is aimed by its transform matrix',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const light = createLight(WHITE);
      light.setPositional(true);
      light.setConeAngle(10);
      // Shines along the plane until the matrix puts it above the center
      light.setPosition(-2, 0, 0);
      light.setTransformMatrix(mat4.fromYRotation(mat4.create(), Math.PI / 2));
      scene.renderer.addLight(light);
      await expectLitAt(scene, [16, 16], OPPOSITE_PIXEL);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU headlight stays at the camera with the matrix of a scene light',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const light = createLight(WHITE);
      light.setTransformMatrix(mat4.fromXRotation(mat4.create(), Math.PI / 2));
      scene.renderer.addLight(light);
      await expectCenter(scene, BLACK);

      light.setLightTypeToHeadLight();
      await expectCenter(scene, WHITE);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU positional light keeps its place far from the world origin',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      // At this distance single precision floats are 0.5 apart, and the
      // light is 0.21875 away from the nearest one.
      const far = 4.5e6;
      const litY = 0.71875;
      scene.actor.setPosition(0, far, 0);
      scene.camera.setFocalPoint(0, far, 0);
      scene.camera.setPosition(0, far, 4);
      scene.renderer.addLight(
        createPositionalLight([LIT_WC[0], far + litY, 0.3])
      );
      await expectLitAt(scene, [25, 4], OPPOSITE_PIXEL);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['getPosition', { positional: true, coneAngle: 90 }, [0, 0, 4]],
  ['getDirection', { positional: false }, [0, 0, -1]],
])(
  'WebGPU light of an application is placed by its own %s()',
  async (getter, values, vector) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const newLight = macro.newInstance((publicAPI, model, initialValues) => {
        vtkLight.extend(publicAPI, model, initialValues);
        publicAPI[getter] = () => [...vector];
      });
      // Without the getter the light would shine along the plane
      scene.renderer.addLight(
        newLight({ ...values, position: [4, 0, 0], focalPoint: [0, 0, 0] })
      );
      await expectCenter(scene, WHITE);
    } finally {
      gc.releaseResources();
    }
  }
);
