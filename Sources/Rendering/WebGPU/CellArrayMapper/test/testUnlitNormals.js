import { it, expect, onTestFinished, vi } from 'vitest';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 32;

// A white mesh in front of a perspective camera.
function createScene(gc, source) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);

  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(gc.registerResource(source).getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);

  const camera = renderer.getActiveCamera();
  camera.setPosition(0, 0, 4);
  camera.setClippingRange(1, 8);

  return {
    property: actor.getProperty(),
    async draw() {
      const capture = view.captureNextImage();
      renderWindow.render();
      const { data } = await testUtils.getImageDataFromURI(await capture);
      return Array.from(data);
    },
  };
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['generated', vtkConeSource],
  ['given', vtkSphereSource],
])(
  'Test WebGPU meshes use %s normals only with lighting',
  async (_, sourceClass) => {
    const gc = testUtils.createGarbageCollector();
    const createBuffer = vi.spyOn(
      globalThis.GPUDevice.prototype,
      'createBuffer'
    );
    onTestFinished(() => createBuffer.mockRestore());

    const lit = createScene(gc, sourceClass.newInstance());
    const litImage = await lit.draw();
    const litBufferCount = createBuffer.mock.calls.length;

    createBuffer.mockClear();
    const unlit = createScene(gc, sourceClass.newInstance());
    unlit.property.setLighting(false);
    const unlitImage = await unlit.draw();
    expect(createBuffer, 'one buffer less').toHaveBeenCalledTimes(
      litBufferCount - 1
    );
    expect(unlitImage).not.toEqual(litImage);

    unlit.property.setLighting(true);
    expect(await unlit.draw(), 'lighting switched on').toEqual(litImage);
    unlit.property.setLighting(false);
    expect(await unlit.draw(), 'lighting switched off').toEqual(unlitImage);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU displacement uses the normals without lighting',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { property, draw } = createScene(
      gc,
      vtkPlaneSource.newInstance({
        origin: [-0.5, -0.5, 0],
        point1: [0.5, -0.5, 0],
        point2: [-0.5, 0.5, 0],
      })
    );
    property.setLighting(false);
    const countDrawnPixels = async () =>
      (await draw()).filter((value, i) => i % 4 === 0 && value > 127).length;
    const flatPixels = await countDrawnPixels();

    // A white texture moves the plane along its normal, toward the camera.
    const texture = gc.registerResource(vtkTexture.newInstance());
    texture.setJsImageData(
      new ImageData(new Uint8ClampedArray(2 * 2 * 4).fill(255), 2, 2)
    );
    property.setDisplacementTexture(texture);
    property.setDisplacementFactor(2);
    expect(await countDrawnPixels()).toBeGreaterThan(2 * flatPixels);
  }
);
