import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/Profiles/Geometry';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import macro from 'vtk.js/Sources/macros';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderPass from 'vtk.js/Sources/Rendering/SceneGraph/RenderPass';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUOpaquePass from 'vtk.js/Sources/Rendering/WebGPU/OpaquePass';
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

it.skipIf(!__VTK_TEST_WEBGPU__).each([1, 4])(
  'renderers without a background blend once with the page, at %i samples',
  async (multiSample) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderers, ...scene } = await createScene(gc, multiSample, [
        { preserveColorBuffer: true },
        { layer: 1, preserveColorBuffer: true },
      ]);
      addPlane(gc, renderers[0], { color: [1, 1, 1], opacity: 0.5 });
      renderers.forEach((renderer) => renderer.resetCamera());
      const image = await capture(scene);
      const alpha = image.data.filter((_, i) => i % 4 === 3);
      expect(Math.abs(Math.max(...alpha) - 128)).toBeLessThanOrEqual(1);
    } finally {
      gc.releaseResources();
    }
  }
);

// An opaque pass that cannot be asked to keep its samples or to start empty.
const newPlainOpaquePass = macro.newInstance((publicAPI, model, values) => {
  vtkWebGPUOpaquePass.extend(publicAPI, model, values);
  delete publicAPI.setPreserveMultisampledColor;
  delete publicAPI.setClearColor;
});

it.skipIf(!__VTK_TEST_WEBGPU__).each([1, 4])(
  'an overlay keeps the scene of a plain opaque pass after a post-pass, at %i samples',
  async (multiSample) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderers, forwardPass, ...scene } = await createScene(
        gc,
        multiSample,
        [{ background: [1, 1, 1] }, { layer: 1, preserveColorBuffer: true }]
      );
      const [below, overlay] = renderers;
      forwardPass.setOpaquePass(gc.registerResource(newPlainOpaquePass()));
      forwardPass.setPostOpaquePasses(below, [{ traverse() {} }]);
      addPlane(gc, overlay, { color: [1, 0, 0] });
      overlay.resetCamera();

      const image = await capture(scene);
      const channel = (offset) => image.data.filter((_, i) => i % 4 === offset);
      expect(Math.min(...channel(0))).toBeGreaterThanOrEqual(254);
      expect(Math.min(...channel(1))).toBe(0);
    } finally {
      gc.releaseResources();
    }
  }
);

// A pass that makes the final image from the color texture of its delegate.
const newCapturingPass = macro.newInstance((publicAPI, model, values) => {
  vtkRenderPass.extend(publicAPI, model, values);
  publicAPI.getCaptureDelegateOutput = () => true;
});

// Reads one row of an rgba16float texture, four half floats per texel.
async function readRow(view, texture, y) {
  const device = view.getDevice().getHandle();
  const buffer = device.createBuffer({
    size: SIZE * 8,
    /* eslint-disable no-undef */
    /* eslint-disable no-bitwise */
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer(
    { texture: texture.getHandle(), origin: [0, y] },
    { buffer, bytesPerRow: SIZE * 8 },
    [SIZE, 1]
  );
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  return new Uint16Array(buffer.getMappedRange());
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([1, 4])(
  'a parent pass finds every renderer in the color texture, at %i samples',
  async (multiSample) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderWindow, view, forwardPass } = await createScene(
        gc,
        multiSample,
        [
          { viewport: [0, 0, 0.5, 1], background: [1, 0, 0] },
          { viewport: [0.5, 0, 1, 1], background: [0, 1, 0] },
        ]
      );
      view.setRenderPasses([
        gc.registerResource(newCapturingPass({ delegates: [forwardPass] })),
      ]);
      renderWindow.render();
      const row = await readRow(
        view,
        forwardPass.getOpaquePass().getColorTextureView().getTexture(),
        SIZE / 2
      );
      const one = 0x3c00;
      const texelAt = (x) => Array.from(row.subarray(4 * x, 4 * x + 4));
      expect(texelAt(SIZE / 4)).toEqual([one, 0, 0, one]);
      expect(texelAt((3 * SIZE) / 4)).toEqual([0, one, 0, one]);
    } finally {
      gc.releaseResources();
    }
  }
);
