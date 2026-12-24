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
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const CANVAS_SIZE = 32;

// Read the color at draw time so consecutive frames can differ.
function clearColorPass(color, drawOrder = []) {
  const renderPass = {
    calls: [],
    views: [],
    releases: 0,
    traverse(rendererNode, renderNode, gpuViews) {
      drawOrder.push('post');
      renderPass.calls.push(rendererNode.getRenderable());
      renderPass.views.push(gpuViews);
      renderNode
        .getCommandEncoder()
        .beginRenderPass({
          colorAttachments: [
            {
              view: gpuViews.colorAttachmentTextureView.getHandle(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: color(),
            },
          ],
        })
        .end();
    },
    releaseGraphicsResources() {
      renderPass.releases++;
    },
  };
  return renderPass;
}

function makePlane(
  resources,
  sceneRenderer,
  { color: rgb, opacity: alpha = 1, z = 0 }
) {
  const surface = resources.registerResource(vtkPlaneSource.newInstance());
  const pointMapper = resources.registerResource(vtkMapper.newInstance());
  pointMapper.setInputConnection(surface.getOutputPort());
  const pointActor = resources.registerResource(vtkActor.newInstance());
  pointActor.setMapper(pointMapper);
  pointActor.setPosition(0, 0, z);
  pointActor.getProperty().setColor(...rgb);
  pointActor.getProperty().setOpacity(alpha);
  pointActor.getProperty().setLighting(false);
  sceneRenderer.addActor(pointActor);
  return pointActor;
}

async function makeView(resources, renderTarget) {
  const gpuView = await createWebGPUView(resources, renderTarget, CANVAS_SIZE);
  const forward = resources.registerResource(
    vtkWebGPUForwardPass.newInstance()
  );
  gpuView.setRenderPasses([forward]);
  return { view: gpuView, forwardPass: forward };
}

function checkPixel(observedValue, expectedValue, tolerance = 1) {
  const withinTolerance = expectedValue.every(
    (component, index) =>
      Math.abs(observedValue[index] - component) <= tolerance
  );
  expect(
    withinTolerance,
    `RGB ${observedValue} differs from ${expectedValue}`
  ).toBe(true);
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'blends translucent geometry over the post-pass color',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const renderTarget = resources.registerResource(
        vtkRenderWindow.newInstance()
      );
      const sceneRenderer = resources.registerResource(
        vtkRenderer.newInstance({ background: [0, 0, 0] })
      );
      renderTarget.addRenderer(sceneRenderer);
      const { view: gpuView, forwardPass: forward } = await makeView(
        resources,
        renderTarget
      );
      const gpuDevice = gpuView.getDevice().getHandle();
      makePlane(resources, sceneRenderer, { color: [0, 0, 1] });
      sceneRenderer.resetCamera();

      const drawOrder = [];
      let rgb = [1, 0, 0, 1];
      const renderPass = clearColorPass(() => rgb, drawOrder);
      forward.setPreOpaquePasses(sceneRenderer, [
        { traverse: () => drawOrder.push('pre') },
      ]);
      expect(forward.setPostOpaquePasses(sceneRenderer, [renderPass])).toBe(
        true
      );
      expect(forward.setPostOpaquePasses(sceneRenderer, [renderPass])).toBe(
        false
      );
      expect(forward.getPostOpaquePasses(sceneRenderer)).toEqual([renderPass]);
      expect(forward.getPreOpaquePasses(sceneRenderer).length).toBe(1);

      const centerRGB = async () => {
        gpuDevice.pushErrorScope('validation');
        const framePixels = await capture({
          view: gpuView,
          renderWindow: renderTarget,
        });
        expect(await gpuDevice.popErrorScope()).toBeNull();
        return rgbaAt(framePixels, CANVAS_SIZE / 2, CANVAS_SIZE / 2).slice(
          0,
          3
        );
      };

      checkPixel(await centerRGB(), [255, 0, 0]);
      rgb = [0, 1, 0, 1];
      checkPixel(await centerRGB(), [0, 255, 0]);
      expect(renderPass.calls).toEqual([sceneRenderer, sceneRenderer]);
      expect(drawOrder).toEqual(['pre', 'post', 'pre', 'post']);
      const opaque = forward.getOpaquePass();
      expect(renderPass.views[1]).toEqual({
        colorTextureView: opaque.getColorTextureView(),
        colorAttachmentTextureView: opaque.getColorAttachmentTextureView(),
        depthTextureView: opaque.getDepthTextureView(),
      });

      const translucent = makePlane(resources, sceneRenderer, {
        color: [0, 0, 1],
        opacity: 0.5,
        z: 0.1,
      });
      rgb = [1, 0, 0, 1];
      checkPixel(await centerRGB(), [128, 0, 128], 3);
      sceneRenderer.removeActor(translucent);

      gpuView.releaseGraphicsResources();
      expect(renderPass.releases).toBe(1);
      rgb = [1, 1, 0, 1];
      checkPixel(await centerRGB(), [255, 255, 0]);

      expect(forward.setPostOpaquePasses(sceneRenderer, [])).toBe(true);
      expect(forward.getPostOpaquePasses(sceneRenderer)).toEqual([]);
      checkPixel(await centerRGB(), [0, 0, 255]);
      expect(renderPass.calls).toHaveLength(4);
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([1, 4])(
  'keeps the opaque image under a post-pass that loads it, at %i samples',
  async (multiSample) => {
    const resources = testUtils.createGarbageCollector();
    try {
      const renderTarget = resources.registerResource(
        vtkRenderWindow.newInstance()
      );
      const sceneRenderer = resources.registerResource(
        vtkRenderer.newInstance({ background: [0, 0, 1] })
      );
      renderTarget.addRenderer(sceneRenderer);
      const { view: gpuView, forwardPass: forward } = await makeView(
        resources,
        renderTarget
      );
      gpuView.setMultiSample(multiSample);
      makePlane(resources, sceneRenderer, { color: [1, 0, 0] });
      sceneRenderer.resetCamera();
      forward.setPostOpaquePasses(sceneRenderer, [
        {
          traverse(rendererNode, renderNode, gpuViews) {
            const attachment = {
              view: gpuViews.colorAttachmentTextureView.getHandle(),
              loadOp: 'load',
              storeOp: 'store',
            };
            if (multiSample > 1) {
              attachment.resolveTarget = gpuViews.colorTextureView.getHandle();
            }
            renderNode
              .getCommandEncoder()
              .beginRenderPass({ colorAttachments: [attachment] })
              .end();
          },
        },
      ]);

      const framePixels = await capture({
        view: gpuView,
        renderWindow: renderTarget,
      });
      checkPixel(
        rgbaAt(framePixels, CANVAS_SIZE / 2, CANVAS_SIZE / 2),
        [255, 0, 0]
      );
      checkPixel(rgbaAt(framePixels, 1, 1), [0, 0, 255]);
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'applies a post-pass only to its registered renderer',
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
      const { view: gpuView, forwardPass: forward } = await makeView(
        resources,
        renderTarget
      );

      const pass = clearColorPass(() => [1, 0, 1, 1]);
      forward.setPostOpaquePasses(right, [pass]);

      const framePixels = await capture({
        view: gpuView,
        renderWindow: renderTarget,
      });
      expect(pass.calls).toEqual([right]);
      checkPixel(
        rgbaAt(framePixels, CANVAS_SIZE / 4, CANVAS_SIZE / 2),
        [0, 0, 255]
      );
      checkPixel(
        rgbaAt(framePixels, (3 * CANVAS_SIZE) / 4, CANVAS_SIZE / 2),
        [255, 0, 255]
      );
    } finally {
      resources.releaseResources();
    }
  }
);
