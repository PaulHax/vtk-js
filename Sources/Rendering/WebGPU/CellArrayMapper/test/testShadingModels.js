import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import { Shading } from 'vtk.js/Sources/Rendering/Core/Property/Constants';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;

// The pictures of a lit sphere that changes its interpolation from one frame
// to the next, in a new view with a device of its own.
async function drawSphere(gc, interpolations) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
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

  const source = gc.registerResource(vtkSphereSource.newInstance());
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);
  renderer.resetCamera();

  const pictures = [];
  for (let i = 0; i < interpolations.length; i++) {
    actor.getProperty().setInterpolation(interpolations[i]);
    const image = view.captureNextImage();
    renderWindow.render();
    // eslint-disable-next-line no-await-in-loop
    pictures.push(await testUtils.getImageDataFromURI(await image));
  }
  return pictures;
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU meshes follow a change to and from PBR shading',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { GOURAUD, PBR } = Shading;
      const [gouraud, pbrSecond] = await drawSphere(gc, [GOURAUD, PBR]);
      const [pbr, gouraudSecond] = await drawSphere(gc, [PBR, GOURAUD]);
      expect(countDifferingPixels(gouraud, pbr)).toBeGreaterThan(0);
      expect(countDifferingPixels(pbrSecond, pbr)).toBe(0);
      expect(countDifferingPixels(gouraudSecond, gouraud)).toBe(0);
    } finally {
      gc.releaseResources();
    }
  }
);
