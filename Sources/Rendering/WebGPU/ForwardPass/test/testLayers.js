import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/Profiles/Geometry';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import testUtils, { centerPixel } from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;

// A window with a renderer for each set of options.
async function createScene(gc, multiSample, rendererOptions) {
  const renderWindow = gc.registerResource(
    vtkRenderWindow.newInstance({ numberOfLayers: 2 })
  );
  const renderers = rendererOptions.map((options) => {
    const renderer = gc.registerResource(vtkRenderer.newInstance(options));
    renderWindow.addRenderer(renderer);
    return renderer;
  });
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  view.setMultiSample(multiSample);
  await view.initialize();
  return { renderWindow, renderers, view };
}

// Renders a frame and returns what the canvas shows. A WebGPU canvas can be
// read only in the task that rendered it.
function show({ renderWindow, view }) {
  renderWindow.render();
  const copy = document.createElement('canvas');
  copy.width = SIZE;
  copy.height = SIZE;
  const context = copy.getContext('2d');
  context.drawImage(view.getCanvas(), 0, 0);
  return context.getImageData(0, 0, SIZE, SIZE);
}

// A square plane, turned so that all of its edges are slanted.
function addPlane(gc, renderer, { color, opacity = 1, x = 0 }) {
  const mapper = gc.registerResource(vtkMapper.newInstance());
  const source = gc.registerResource(vtkPlaneSource.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.setPosition(x, 0, 0);
  actor.rotateZ(20);
  actor.getProperty().setColor(...color);
  actor.getProperty().setOpacity(opacity);
  actor.getProperty().setLighting(false);
  renderer.addActor(actor);
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([1, 4])(
  'an overlay blends with the scene below it, at %i samples',
  async (multiSample) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderers, ...scene } = await createScene(gc, multiSample, [
        { background: [1, 1, 1] },
        { layer: 1, preserveColorBuffer: true },
      ]);
      const [below, overlay] = renderers;
      addPlane(gc, below, { color: [1, 1, 1], opacity: 0.5 });
      addPlane(gc, overlay, { color: [1, 0, 0], x: -0.8 });
      addPlane(gc, overlay, { color: [1, 0, 0], x: 0.8, opacity: 0.5 });
      renderers.forEach((renderer) => renderer.resetCamera());

      // Mixing white with red leaves the red channel full in every pixel.
      const image = show(scene);
      const channel = (offset) => image.data.filter((_, i) => i % 4 === offset);
      expect(Math.min(...channel(0))).toBeGreaterThanOrEqual(254);
      expect(Math.min(...channel(1))).toBe(0);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a translucent mesh keeps its color on a transparent canvas',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderers, ...scene } = await createScene(gc, 1, [
        { preserveColorBuffer: true },
      ]);
      const [renderer] = renderers;
      addPlane(gc, renderer, { color: [1, 0, 0], opacity: 0.5 });
      renderer.resetCamera();

      const [red, green, blue, alpha] = centerPixel(show(scene));
      expect(Math.abs(alpha - 127.5)).toBeLessThan(2);
      expect(red).toBeGreaterThanOrEqual(253);
      expect([green, blue]).toEqual([0, 0]);
    } finally {
      gc.releaseResources();
    }
  }
);
