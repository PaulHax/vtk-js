import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/Profiles/Geometry';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import {
  capture,
  createWebGPUView,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;

// A window with a renderer for each set of options, drawn by a forward pass.
async function createScene(gc, multiSample, rendererOptions) {
  const renderWindow = gc.registerResource(
    vtkRenderWindow.newInstance({ numberOfLayers: 2 })
  );
  const renderers = rendererOptions.map((options) => {
    const renderer = gc.registerResource(vtkRenderer.newInstance(options));
    renderWindow.addRenderer(renderer);
    return renderer;
  });
  const view = await createWebGPUView(gc, renderWindow, SIZE);
  view.setMultiSample(multiSample);
  const forwardPass = gc.registerResource(vtkWebGPUForwardPass.newInstance());
  view.setRenderPasses([forwardPass]);
  return { renderWindow, renderers, view, forwardPass };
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

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  [1, 'without a post-pass'],
  [1, 'with a post-pass'],
  [4, 'without a post-pass'],
  [4, 'with a post-pass'],
])(
  'an overlay blends with the scene below it, at %i samples %s',
  async (multiSample, postPass) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderers, forwardPass, ...scene } = await createScene(
        gc,
        multiSample,
        [{ background: [1, 1, 1] }, { layer: 1, preserveColorBuffer: true }]
      );
      const [below, overlay] = renderers;
      if (postPass === 'with a post-pass') {
        forwardPass.setPostOpaquePasses(below, [{ traverse() {} }]);
      }
      addPlane(gc, below, { color: [1, 1, 1], opacity: 0.5 });
      addPlane(gc, overlay, { color: [1, 0, 0], x: -0.8 });
      addPlane(gc, overlay, { color: [1, 0, 0], x: 0.8, opacity: 0.5 });
      renderers.forEach((renderer) => renderer.resetCamera());

      // Mixing white with red leaves the red channel full in every pixel.
      const image = await capture(scene);
      const channel = (offset) => image.data.filter((_, i) => i % 4 === offset);
      expect(Math.min(...channel(0))).toBeGreaterThanOrEqual(254);
      expect(Math.min(...channel(1))).toBe(0);
    } finally {
      gc.releaseResources();
    }
  }
);
