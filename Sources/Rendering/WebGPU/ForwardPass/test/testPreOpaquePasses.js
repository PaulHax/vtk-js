import { expect, it } from 'vitest';

import macro from 'vtk.js/Sources/macros';
import 'vtk.js/Sources/Rendering/Profiles/Geometry';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkViewNode from 'vtk.js/Sources/Rendering/SceneGraph/ViewNode';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUFullScreenQuad from 'vtk.js/Sources/Rendering/WebGPU/FullScreenQuad';
import vtkWebGPUSourceOverTranslucentPass from 'vtk.js/Sources/Rendering/WebGPU/SourceOverTranslucentPass';
import vtkWebGPUTextureView from 'vtk.js/Sources/Rendering/WebGPU/TextureView';
import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';
import {
  capture,
  compareAwayFromEdges,
  countLitPixels,
  createWebGPUView,
  replaceDevice,
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const CANVAS_SIZE = 32;

// A mapper whose actor copies, pixel for pixel, the texture its `source`
// returns into its renderer's viewport in the opaque pass. Its quad lies in
// front of the background, so the renderer's clear does not cover it.
const newTextureCopyMapper = macro.newInstance((publicAPI, model, init) => {
  Object.assign(model, { source: undefined }, init);
  vtkMapper.extend(publicAPI, model, init);
  macro.setGet(publicAPI, model, ['source']);
  model.classHierarchy.push('vtkTextureCopyMapper');
}, 'vtkTextureCopyMapper');

const copyFragment = `
//VTK::Mapper::Dec

//VTK::TCoord::Dec

//VTK::RenderEncoder::Dec

//VTK::IOStructs::Dec

@fragment
fn main(
//VTK::IOStructs::Input
)
//VTK::IOStructs::Output
{
  var output: fragmentOutput;
  var computedColor: vec4<f32> =
    textureLoad(copySource, vec2<i32>(input.fragPos.xy), 0);
  //VTK::RenderEncoder::Impl
  return output;
}
`;

const newWebGPUTextureCopyMapper = macro.newInstance(
  (publicAPI, model, init) => {
    vtkViewNode.extend(publicAPI, model, init);
    model.classHierarchy.push('vtkWebGPUTextureCopyMapper');

    publicAPI.opaquePass = (prepass) => {
      const texture = model.renderable.getSource()();
      if (!prepass || !texture) {
        return;
      }
      const renNode = publicAPI.getFirstAncestorOfType('vtkWebGPURenderer');
      const device = renNode.getParent().getDevice();
      if (model.device !== device) {
        model.device = device;
        model.texture = undefined;
        model.quad = vtkWebGPUFullScreenQuad.newInstance();
        model.quad.setDevice(device);
        model.quad.setPipelineHash('textureCopy');
        model.quad.setFragmentShaderTemplate(copyFragment);
        const replacements = model.quad.getShaderReplacements();
        replacements.set('replaceShaderPosition', (hash, pipeline) => {
          const vDesc = pipeline.getShaderDescription('vertex');
          vDesc.addBuiltinOutput('vec4<f32>', '@builtin(position) Position');
          vDesc.setCode(
            vDesc
              .getCode()
              .replace(
                '//VTK::Position::Impl',
                'output.Position = vec4<f32>(vertexBC.xy, 0.5, 1.0);'
              )
          );
        });
        replacements.set('replaceShaderTCoord', (hash, pipeline) => {
          pipeline
            .getShaderDescription('fragment')
            .addBuiltinInput('vec4<f32>', '@builtin(position) fragPos');
        });
        model.view = vtkWebGPUTextureView.newInstance({ label: 'copySource' });
      }
      if (model.texture !== texture) {
        model.texture = texture;
        model.view.createFromTextureHandle(texture, { format: texture.format });
        model.quad.setTextureViews([model.view]);
      }
      const encoder = renNode.getRenderEncoder();
      renNode.scissorAndViewport(encoder);
      model.quad.prepareAndDraw(encoder);
    };
  },
  'vtkWebGPUTextureCopyMapper'
);
registerOverride('vtkTextureCopyMapper', newWebGPUTextureCopyMapper);

// A pre-opaque pass that clears a texture of its own, the size of the canvas,
// to the color `color()` returns when the pass runs.
function createClearPass(color) {
  const pass = {
    texture: undefined,
    calls: [],
    releases: 0,
    traverse(renNode, viewNode) {
      pass.calls.push(renNode.getRenderable());
      const device = viewNode.getDevice().getHandle();
      const { width, height } = viewNode.getCanvas();
      if (
        pass.texture?.width !== width ||
        pass.texture?.height !== height ||
        pass.device !== device
      ) {
        pass.texture?.destroy();
        pass.device = device;
        pass.texture = device.createTexture({
          label: 'preOpaqueTarget',
          size: { width, height },
          format: 'rgba8unorm',
          // eslint-disable-next-line no-bitwise, no-undef
          usage:
            GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        });
      }
      viewNode
        .getCommandEncoder()
        .beginRenderPass({
          colorAttachments: [
            {
              view: pass.texture.createView(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: color(),
            },
          ],
        })
        .end();
    },
    releaseGraphicsResources() {
      pass.releases++;
      pass.texture?.destroy();
      pass.texture = undefined;
    },
  };
  return pass;
}

function addTextureCopyActor(gc, renderer, source) {
  const plane = gc.registerResource(vtkPlaneSource.newInstance());
  const mapper = gc.registerResource(newTextureCopyMapper({ source }));
  mapper.setInputConnection(plane.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);
}

async function createView(gc, renderWindow) {
  const view = await createWebGPUView(gc, renderWindow, CANVAS_SIZE);
  const forwardPass = gc.registerResource(vtkWebGPUForwardPass.newInstance());
  view.setRenderPasses([forwardPass]);
  return { view, forwardPass };
}

function expectRGB(actual, expected) {
  const close = expected.every(
    (channel, i) => Math.abs(actual[i] - channel) <= 1
  );
  expect(close, `RGB ${actual} differs from ${expected}`).toBe(true);
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'runs a pre-opaque pass before the opaque actors of the same frame',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
      const renderer = gc.registerResource(
        vtkRenderer.newInstance({ background: [0, 0, 1] })
      );
      renderWindow.addRenderer(renderer);
      const { view, forwardPass } = await createView(gc, renderWindow);
      const device = view.getDevice().getHandle();

      let color = [1, 0, 0, 1];
      const pass = createClearPass(() => color);
      addTextureCopyActor(gc, renderer, () => pass.texture);
      expect(forwardPass.setPreOpaquePasses(renderer, [pass])).toBe(true);
      expect(forwardPass.setPreOpaquePasses(renderer, [pass])).toBe(false);
      expect(forwardPass.getPreOpaquePasses(renderer)).toEqual([pass]);

      const pixel = async () => {
        device.pushErrorScope('validation');
        const image = await capture({ view, renderWindow });
        expect(await device.popErrorScope()).toBeNull();
        return rgbaAt(image, CANVAS_SIZE / 2, CANVAS_SIZE / 2).slice(0, 3);
      };

      // Each frame shows the color its own pre-opaque pass wrote, which a
      // pass run after the opaque pass could not provide.
      expectRGB(await pixel(), [255, 0, 0]);
      color = [0, 1, 0, 1];
      expectRGB(await pixel(), [0, 255, 0]);
      expect(pass.calls).toEqual([renderer, renderer]);

      // Released passes stay set and rebuild in the next frame.
      view.releaseGraphicsResources();
      expect(pass.releases).toBe(1);
      color = [1, 1, 0, 1];
      expectRGB(await pixel(), [255, 255, 0]);

      // Without the pass the actor draws nothing and the background shows.
      expect(forwardPass.setPreOpaquePasses(renderer, [])).toBe(true);
      expect(forwardPass.getPreOpaquePasses(renderer)).toEqual([]);
      pass.releaseGraphicsResources();
      expectRGB(await pixel(), [0, 0, 255]);
      expect(pass.calls.length).toBe(3);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'runs pre-opaque passes only for the renderer they are set on',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
      const left = gc.registerResource(
        vtkRenderer.newInstance({ background: [0, 0, 1] })
      );
      left.setViewport(0, 0, 0.5, 1);
      const right = gc.registerResource(
        vtkRenderer.newInstance({ background: [0, 0, 1] })
      );
      right.setViewport(0.5, 0, 1, 1);
      renderWindow.addRenderer(left);
      renderWindow.addRenderer(right);
      const { view, forwardPass } = await createView(gc, renderWindow);

      const pass = createClearPass(() => [1, 0, 1, 1]);
      addTextureCopyActor(gc, left, () => pass.texture);
      addTextureCopyActor(gc, right, () => pass.texture);
      forwardPass.setPreOpaquePasses(right, [pass]);

      const image = await capture({ view, renderWindow });
      expect(pass.calls).toEqual([right]);
      // The left actor renders before the pass ever ran, so it has no texture
      // and its renderer shows the background.
      expectRGB(rgbaAt(image, CANVAS_SIZE / 4, CANVAS_SIZE / 2), [0, 0, 255]);
      expectRGB(
        rgbaAt(image, (3 * CANVAS_SIZE) / 4, CANVAS_SIZE / 2),
        [255, 0, 255]
      );

      await capture({ view, renderWindow });
      expect(pass.calls).toEqual([right, right]);
    } finally {
      gc.releaseResources();
    }
  }
);

// An empty overlay above a scene whose left half is blue
async function createOverlaidScene(gc, sceneOptions) {
  const renderWindow = gc.registerResource(
    vtkRenderWindow.newInstance({ numberOfLayers: 2 })
  );
  const [scene, overlay] = [
    sceneOptions,
    { layer: 1, preserveColorBuffer: true },
  ].map((options) => {
    const renderer = gc.registerResource(vtkRenderer.newInstance(options));
    renderWindow.addRenderer(renderer);
    return renderer;
  });
  const camera = scene.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(0.5);
  const plane = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-0.5, -0.5, 0],
      point1: [0, -0.5, 0],
      point2: [-0.5, 0.5, 0],
    })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(plane.getOutputPort());
  const blue = gc.registerResource(vtkActor.newInstance());
  blue.setMapper(mapper);
  blue.getProperty().setLighting(false);
  blue.getProperty().setColor(0, 0, 1);
  scene.addActor(blue);
  const views = await createView(gc, renderWindow);
  return { renderWindow, scene, overlay, ...views };
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['before the frame', 1],
  ['before the frame', 4],
  ['during the frame', 1],
  ['during the frame', 4],
])(
  'a pre-opaque pass of an overlay, set %s, finds the scene below on the canvas, at %i samples',
  async (time, multiSample) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderWindow, scene, overlay, view, forwardPass } =
        await createOverlaidScene(gc, { background: [1, 0, 0] });
      view.setMultiSample(multiSample);
      // The overlay shows the left half of the canvas on the right
      const half = CANVAS_SIZE / 2;
      const texture = view
        .getDevice()
        .getHandle()
        .createTexture({
          label: 'canvasCopy',
          size: [CANVAS_SIZE, CANVAS_SIZE],
          format: navigator.gpu.getPreferredCanvasFormat(),
          // eslint-disable-next-line no-bitwise, no-undef
          usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
        });
      gc.registerResource({ delete: () => texture.destroy() });
      const copyCanvas = {
        traverse: (renNode, viewNode) =>
          viewNode
            .getCommandEncoder()
            .copyTextureToTexture(
              { texture: viewNode.getCurrentTexture() },
              { texture, origin: [half, 0] },
              [half, CANVAS_SIZE]
            ),
      };
      const setPass = () =>
        forwardPass.setPreOpaquePasses(overlay, [copyCanvas]);
      if (time === 'before the frame') {
        setPass();
      } else {
        forwardPass.setPostOpaquePasses(scene, [{ traverse: setPass }]);
      }
      addTextureCopyActor(gc, overlay, () => texture);
      const image = await capture({ view, renderWindow });
      expectRGB(rgbaAt(image, half + half / 2, half), [0, 0, 255]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([1, 4])(
  'a pre-opaque pass can draw with the opaque pass and keeps the scene below, at %i samples',
  async (multiSample) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderWindow, scene, overlay, view, forwardPass } =
        await createOverlaidScene(gc, { preserveColorBuffer: true });
      view.setMultiSample(multiSample);
      // Makes the overlay continue from the samples of the scene
      forwardPass.setPostOpaquePasses(scene, [{ traverse() {} }]);
      const drawOpaque = {
        traverse: (renNode, viewNode) =>
          forwardPass.getOpaquePass().traverse(renNode, viewNode),
      };
      forwardPass.setPreOpaquePasses(overlay, [drawOpaque]);
      const image = await capture({ view, renderWindow });
      expectRGB(rgbaAt(image, CANVAS_SIZE / 4, CANVAS_SIZE / 2), [0, 0, 255]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([1, 4])(
  'in a reduced image, a renderer with an empty pre-opaque pass shows no hidden actor of the frame before, at %i samples',
  async (multiSample) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderWindow, scene, view, forwardPass } =
        await createOverlaidScene(gc, { preserveColorBuffer: true });
      view.setMultiSample(multiSample);
      forwardPass.setImageReductionFactor(2);
      forwardPass.setPreOpaquePasses(scene, [{ traverse() {} }]);
      const pixel = async () =>
        rgbaAt(
          await capture({ view, renderWindow }),
          CANVAS_SIZE / 4,
          CANVAS_SIZE / 2
        );
      expect(await pixel()).toEqual([0, 0, 255, 255]);
      scene.getActors()[0].setVisibility(false);
      expect(await pixel()).toEqual([0, 0, 0, 0]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([1, 4])(
  'an overlay with an empty pre-opaque pass blends a translucent scene below once with the page, at %i samples',
  async (multiSample) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderWindow, scene, overlay, view, forwardPass } =
        await createOverlaidScene(gc, { preserveColorBuffer: true });
      view.setMultiSample(multiSample);
      scene.getActors()[0].getProperty().setOpacity(0.5);
      forwardPass.setPreOpaquePasses(overlay, [{ traverse() {} }]);
      const image = await capture({ view, renderWindow });
      const [, , , alpha] = rgbaAt(image, CANVAS_SIZE / 4, CANVAS_SIZE / 2);
      expect(Math.abs(alpha - 127.5)).toBeLessThanOrEqual(1);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a pre-opaque pass can set the post-opaque passes of its frame',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
      const renderer = gc.registerResource(
        vtkRenderer.newInstance({ background: [0, 0, 1] })
      );
      renderWindow.addRenderer(renderer);
      const { view, forwardPass } = await createView(gc, renderWindow);
      const paintRed = {
        traverse: (renNode, viewNode, { colorTextureView }) =>
          viewNode
            .getCommandEncoder()
            .beginRenderPass({
              colorAttachments: [
                {
                  view: colorTextureView.getHandle(),
                  loadOp: 'clear',
                  storeOp: 'store',
                  clearValue: [1, 0, 0, 1],
                },
              ],
            })
            .end(),
      };
      const setPostPass = {
        traverse: () => forwardPass.setPostOpaquePasses(renderer, [paintRed]),
      };
      forwardPass.setPreOpaquePasses(renderer, [setPostPass]);
      const image = await capture({ view, renderWindow });
      expectRGB(rgbaAt(image, CANVAS_SIZE / 2, CANVAS_SIZE / 2), [255, 0, 0]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'samples the pre-pass texture with and without MSAA',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const renderTarget = resources.registerResource(
        vtkRenderWindow.newInstance()
      );
      const sceneRenderer = resources.registerResource(
        vtkRenderer.newInstance({ background: [0, 0, 1] })
      );
      renderTarget.addRenderer(sceneRenderer);
      const { view: gpuView, forwardPass: forward } = await createView(
        resources,
        renderTarget
      );
      const gpuDevice = gpuView.getDevice().getHandle();

      let rgb = [1, 0, 0, 1];
      const renderPass = createClearPass(() => rgb);
      addTextureCopyActor(resources, sceneRenderer, () => renderPass.texture);
      forward.setPreOpaquePasses(sceneRenderer, [renderPass]);
      // Rotate the square to force partial pixel coverage.
      const surface = resources.registerResource(
        vtkPlaneSource.newInstance({
          origin: [-0.25, -0.25, 0.1],
          point1: [0.25, -0.25, 0.1],
          point2: [-0.25, 0.25, 0.1],
        })
      );
      const surfaceMapper = resources.registerResource(vtkMapper.newInstance());
      surfaceMapper.setInputConnection(surface.getOutputPort());
      const square = resources.registerResource(vtkActor.newInstance());
      square.setMapper(surfaceMapper);
      square.getProperty().setLighting(false);
      square.rotateZ(30);
      sceneRenderer.addActor(square);
      const captureValidated = async () => {
        gpuDevice.pushErrorScope('validation');
        const framePixels = await capture({
          view: gpuView,
          renderWindow: renderTarget,
        });
        expect(await gpuDevice.popErrorScope()).toBeNull();
        return framePixels;
      };

      const cornerRGB = (image) => rgbaAt(image, 2, 2).slice(0, 3);
      const singleSample = await captureValidated();
      gpuView.setMultiSample(4);
      const multisampled = await captureValidated();
      const interior = compareAwayFromEdges(singleSample, multisampled);
      expect(interior.pixels).toBeGreaterThan((CANVAS_SIZE * CANVAS_SIZE) / 2);
      expect(interior.max).toBe(0);
      expect(interior.differing).toBeGreaterThan(0);
      const isPartiallyCovered = ([r, g, b]) =>
        r === 255 && g === b && g > 0 && g < 255;
      expect(countLitPixels(singleSample, isPartiallyCovered)).toBe(0);
      expect(countLitPixels(multisampled, isPartiallyCovered)).toBeGreaterThan(
        0
      );
      expectRGB(cornerRGB(multisampled), [255, 0, 0]);

      rgb = [0, 1, 0, 1];
      expectRGB(cornerRGB(await captureValidated()), [0, 255, 0]);

      gpuView.releaseGraphicsResources();
      rgb = [1, 1, 0, 1];
      expectRGB(cornerRGB(await captureValidated()), [255, 255, 0]);

      gpuView.setMultiSample(1);
      rgb = [1, 0, 0, 1];
      expect(Array.from((await captureValidated()).data)).toEqual(
        Array.from(singleSample.data)
      );
      expect(renderPass.calls).toHaveLength(5);
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'releases shared passes once and reuses them after device loss',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const renderTarget = resources.registerResource(
        vtkRenderWindow.newInstance()
      );
      const left = resources.registerResource(
        vtkRenderer.newInstance({ background: [0, 0, 1] })
      );
      left.setViewport(0, 0, 0.5, 1);
      const right = resources.registerResource(
        vtkRenderer.newInstance({ background: [0, 0, 1] })
      );
      right.setViewport(0.5, 0, 1, 1);
      renderTarget.addRenderer(left);
      renderTarget.addRenderer(right);
      const { view: gpuView, forwardPass: forward } = await createView(
        resources,
        renderTarget
      );
      const translucent = resources.registerResource(
        vtkWebGPUSourceOverTranslucentPass.newInstance()
      );
      forward.setTranslucentPass(translucent);

      let rgb = [1, 0, 0, 1];
      const sharedPass = createClearPass(() => rgb);
      const deletedPass = createClearPass(() => [0, 1, 0, 1]);
      deletedPass.isDeleted = () => true;
      const postPass = {
        devices: [],
        releases: 0,
        traverse(rendererNode, renderNode) {
          postPass.devices.push(renderNode.getDevice().getHandle());
        },
        releaseGraphicsResources() {
          postPass.releases++;
        },
      };
      addTextureCopyActor(resources, left, () => sharedPass.texture);
      addTextureCopyActor(resources, right, () => sharedPass.texture);
      forward.setPreOpaquePasses(left, [sharedPass]);
      forward.setPreOpaquePasses(right, [sharedPass, deletedPass]);
      forward.setPostOpaquePasses(left, [postPass]);
      forward.setPostOpaquePasses(right, [postPass, sharedPass]);
      const fixture = { view: gpuView, renderWindow: renderTarget };
      const viewportColors = (image) => [
        rgbaAt(image, CANVAS_SIZE / 4, CANVAS_SIZE / 2).slice(0, 3),
        rgbaAt(image, (3 * CANVAS_SIZE) / 4, CANVAS_SIZE / 2).slice(0, 3),
      ];
      expect(viewportColors(await capture(fixture))).toEqual([
        [255, 0, 0],
        [255, 0, 0],
      ]);
      const previousDevice = gpuView.getDevice().getHandle();

      expect((await replaceDevice(fixture)).reason).toBe('destroyed');
      expect(sharedPass.releases).toBe(1);
      expect(deletedPass.releases).toBe(0);
      expect(postPass.releases).toBe(1);
      expect(sharedPass.texture).toBeUndefined();

      // The new device must run both original pass lists.
      rgb = [1, 1, 0, 1];
      const gpuDevice = gpuView.getDevice().getHandle();
      expect(gpuDevice).not.toBe(previousDevice);
      gpuDevice.pushErrorScope('validation');
      const framePixels = await capture(fixture);
      expect(await gpuDevice.popErrorScope()).toBeNull();
      expect(sharedPass.device).toBe(gpuDevice);
      expect(viewportColors(framePixels)).toEqual([
        [255, 255, 0],
        [255, 255, 0],
      ]);
      expect(forward.getPreOpaquePasses(right)).toEqual([
        sharedPass,
        deletedPass,
      ]);
      expect(forward.getPostOpaquePasses(right)).toEqual([
        postPass,
        sharedPass,
      ]);
      expect(postPass.devices.at(-1)).toBe(gpuDevice);
      expect(forward.getTranslucentPass()).toBe(translucent);
    } finally {
      resources.releaseResources();
    }
  }
);
