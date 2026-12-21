import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkGLTFImporter from 'vtk.js/Sources/IO/Geometry/GLTFImporter';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 32;

// An unlit triangle covering the view whose COLOR_0 is half-transparent red,
// with a material in the given glTF alpha mode.
function triangleGLTF(alphaMode) {
  const bytes = new Uint8Array(48);
  new Float32Array(bytes.buffer, 0, 9).set([-10, -10, 0, 10, -10, 0, 0, 10, 0]);
  bytes.set([255, 0, 0, 128, 255, 0, 0, 128, 255, 0, 0, 128], 36);
  const json = {
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_materials_unlit'],
    buffers: [
      {
        byteLength: bytes.length,
        uri: `data:application/octet-stream;base64,${btoa(String.fromCharCode(...bytes))}`,
      },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 12 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [-10, -10, 0],
        max: [10, 10, 0],
      },
      {
        bufferView: 1,
        componentType: 5121,
        normalized: true,
        count: 3,
        type: 'VEC4',
      },
    ],
    materials: [
      {
        pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] },
        alphaMode,
        extensions: { KHR_materials_unlit: {} },
      },
    ],
    meshes: [
      {
        primitives: [
          { attributes: { POSITION: 0, COLOR_0: 1 }, material: 0, mode: 4 },
        ],
      },
    ],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  return new TextEncoder().encode(JSON.stringify(json)).buffer;
}

// The RGB at the center of the imported triangle drawn over opaque green.
async function renderOverGreen(gc, alphaMode) {
  // Released before the renderer, which it removes its actors from.
  const importer = gc.registerResource(vtkGLTFImporter.newInstance());
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(
    vtkRenderer.newInstance({ background: [0, 0, 0] })
  );
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  await new Promise((resolve) => {
    const ready = view.onInitialized(() => {
      ready.unsubscribe();
      resolve();
    });
    view.initialize();
  });

  const plane = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-2, -2, -1],
      point1: [2, -2, -1],
      point2: [-2, 2, -1],
    })
  );
  const planeMapper = gc.registerResource(vtkMapper.newInstance());
  planeMapper.setInputConnection(plane.getOutputPort());
  const ground = gc.registerResource(vtkActor.newInstance());
  ground.setMapper(planeMapper);
  ground.getProperty().setColor(0, 1, 0);
  ground.getProperty().setLighting(false);
  renderer.addActor(ground);

  importer.setRenderer(renderer);
  await new Promise((resolve) => {
    const ready = importer.onReady(() => {
      ready.unsubscribe();
      resolve();
    });
    importer.parseAsBinary(triangleGLTF(alphaMode));
  });
  importer.importActors();

  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(1);
  camera.setFocalPoint(0, 0, 0);
  camera.setPosition(0, 0, 4);
  camera.setClippingRange(1, 8);

  const image = view.captureNextImage();
  renderWindow.render();
  const { data, width } = await testUtils.getImageDataFromURI(await image);
  const center = ((SIZE / 2) * width + SIZE / 2) * 4;
  return Array.from(data.subarray(center, center + 3));
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'glTF opaque materials ignore the alpha of their vertex colours',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const opaque = await renderOverGreen(gc, 'OPAQUE');
      expect(opaque[0], `${opaque}`).toBeGreaterThan(240);
      expect(opaque[1], `${opaque}`).toBeLessThan(10);

      const blended = await renderOverGreen(gc, 'BLEND');
      expect(Math.abs(blended[0] - 128), `${blended}`).toBeLessThanOrEqual(4);
      expect(Math.abs(blended[1] - 128), `${blended}`).toBeLessThanOrEqual(4);
    } finally {
      gc.releaseResources();
    }
  }
);
