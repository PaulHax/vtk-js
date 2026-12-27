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

// An unlit triangle covering the view whose COLOR_0 is half-transparent red.
// It has the first of the materials, and there is a variant for each of them.
function triangleGLTF(materials) {
  const bytes = new Uint8Array(48);
  new Float32Array(bytes.buffer, 0, 9).set([-10, -10, 0, 10, -10, 0, 0, 10, 0]);
  bytes.set([255, 0, 0, 128, 255, 0, 0, 128, 255, 0, 0, 128], 36);
  const json = {
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_materials_unlit', 'KHR_materials_variants'],
    extensions: {
      KHR_materials_variants: {
        variants: materials.map(({ alphaMode }) => ({ name: alphaMode })),
      },
    },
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
    materials: materials.map(({ alphaMode, extensions }) => ({
      pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] },
      alphaMode,
      extensions: { ...extensions, KHR_materials_unlit: {} },
    })),
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0, COLOR_0: 1 },
            material: 0,
            mode: 4,
            extensions: {
              KHR_materials_variants: {
                mappings: materials.map((_, i) => ({
                  material: i,
                  variants: [i],
                })),
              },
            },
          },
        ],
      },
    ],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  return new TextEncoder().encode(JSON.stringify(json)).buffer;
}

// The importer of the triangle, and a function that draws it over opaque green
// and returns the RGB at its center.
async function importOverGreen(gc, materials) {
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
    importer.parseAsBinary(triangleGLTF(materials));
  });
  importer.importActors();

  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(1);
  camera.setFocalPoint(0, 0, 0);
  camera.setPosition(0, 0, 4);
  camera.setClippingRange(1, 8);

  const renderCenter = async () => {
    const image = view.captureNextImage();
    renderWindow.render();
    const { data, width } = await testUtils.getImageDataFromURI(await image);
    const center = ((SIZE / 2) * width + SIZE / 2) * 4;
    return Array.from(data.subarray(center, center + 3));
  };
  return { importer, renderCenter };
}

function expectOpaqueRed(rgb) {
  expect(rgb[0], `${rgb}`).toBeGreaterThan(240);
  expect(rgb[1], `${rgb}`).toBeLessThan(10);
}

function expectHalfRed(rgb) {
  expect(Math.abs(rgb[0] - 128), `${rgb}`).toBeLessThanOrEqual(4);
  expect(Math.abs(rgb[1] - 128), `${rgb}`).toBeLessThanOrEqual(4);
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'glTF opaque materials ignore the alpha of their vertex colours',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const opaque = await importOverGreen(gc, [{ alphaMode: 'OPAQUE' }]);
      expectOpaqueRed(await opaque.renderCenter());

      const blended = await importOverGreen(gc, [{ alphaMode: 'BLEND' }]);
      expectHalfRed(await blended.renderCenter());
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'glTF opaque materials ignore the alpha of an extension',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderCenter } = await importOverGreen(gc, [
        {
          alphaMode: 'OPAQUE',
          extensions: {
            KHR_materials_pbrSpecularGlossiness: {
              diffuseFactor: [1, 1, 1, 0.5],
            },
          },
        },
      ]);
      expectOpaqueRed(await renderCenter());
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'glTF vertex colours use their alpha as the material variant asks',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { importer, renderCenter } = await importOverGreen(gc, [
        { alphaMode: 'OPAQUE' },
        { alphaMode: 'BLEND' },
      ]);
      expectOpaqueRed(await renderCenter());
      await importer.switchToVariant(1);
      expectHalfRed(await renderCenter());
      await importer.switchToVariant(0);
      expectOpaqueRed(await renderCenter());
    } finally {
      gc.releaseResources();
    }
  }
);

it('glTF vertex colours keep four components for every alpha mode', async () => {
  const gc = testUtils.createGarbageCollector();
  const importer = gc.registerResource(vtkGLTFImporter.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  importer.setRenderer(renderer);
  await new Promise((resolve) => {
    importer.onReady(resolve);
    importer.parseAsBinary(
      triangleGLTF([{ alphaMode: 'OPAQUE' }, { alphaMode: 'BLEND' }])
    );
  });
  importer.importActors();

  // Each node also has an actor without a mesh
  const [pointData] = renderer
    .getActors()
    .map((actor) => actor.getMapper().getInputData())
    .filter((polyData) => polyData.getNumberOfPoints())
    .map((polyData) => polyData.getPointData());
  const colors = pointData.getScalars();
  for (const variant of [0, 1, 0]) {
    await importer.switchToVariant(variant);
    expect(pointData.getScalars()).toBe(colors);
    expect(colors.getNumberOfComponents()).toBe(4);
    expect(colors.getNumberOfTuples()).toBe(3);
    // What the application paints stays when the material changes
    const values = colors.getData();
    values.set([0, 0, 1], 4 * variant);
    colors.modified();
  }
  expect(Array.from(colors.getData())).toEqual([
    0, 0, 1, 1, 0, 0, 1, 1, 1, 0, 0, 1,
  ]);
  gc.releaseResources();
});
