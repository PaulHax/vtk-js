import { expect, it, vi } from 'vitest';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import 'vtk.js/Sources/Rendering/Profiles/Volume';
import macro from 'vtk.js/Sources/macros';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import vtkVolume from 'vtk.js/Sources/Rendering/Core/Volume';
import vtkVolumeMapper from 'vtk.js/Sources/Rendering/Core/VolumeMapper';
import vtkWebGPURenderer from 'vtk.js/Sources/Rendering/WebGPU/Renderer';
import vtkWebGPUShaderCache from 'vtk.js/Sources/Rendering/WebGPU/ShaderCache';
import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';
import vtkWebGPUVolumePass from 'vtk.js/Sources/Rendering/WebGPU/VolumePass';
import vtkWebGPUVolumePassFSQ from 'vtk.js/Sources/Rendering/WebGPU/VolumePassFSQ';
import { createVolume } from 'vtk.js/Sources/Testing/renderTestUtils';
import testUtils, {
  countDifferingPixels,
  pixelAt,
  skipVolumesOnSoftware,
} from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 200;
const HALF = SIZE / 2;

async function createScene(gc, context) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  const interactor = gc.registerResource(
    vtkRenderWindowInteractor.newInstance()
  );
  interactor.setView(view);
  interactor.initialize();
  await view.initialize();
  skipVolumesOnSoftware(context, view);

  const addRenderer = (options, newRenderer = vtkRenderer.newInstance) => {
    const renderer = gc.registerResource(newRenderer(options));
    renderWindow.addRenderer(renderer);
    return renderer;
  };
  const capture = async () => {
    const image = view.captureNextImage();
    renderWindow.render();
    return testUtils.getImageDataFromURI(await image);
  };
  return { view, interactor, addRenderer, capture };
}

// Shows a square of `height` world units around the origin.
function lookAtOrigin(renderer, height) {
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(height / 2);
  camera.setFocalPoint(0, 0, 0);
  camera.setPosition(0, 0, 100);
  camera.setClippingRange(1, 200);
}

// An opaque cube of one color, 7 units wide.
function createSolidVolume(gc, rgb) {
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(8, 8, 8);
  image.setOrigin(-3.5, -3.5, -3.5);
  image.getPointData().setScalars(
    vtkDataArray.newInstance({
      values: new Uint8Array(8 ** 3).fill(255),
      numberOfComponents: 1,
    })
  );
  const mapper = gc.registerResource(vtkVolumeMapper.newInstance());
  mapper.setInputData(image);
  mapper.setSampleDistance(0.2);
  const volume = gc.registerResource(vtkVolume.newInstance());
  volume.setMapper(mapper);
  const color = gc.registerResource(vtkColorTransferFunction.newInstance());
  color.addRGBPoint(0, ...rgb);
  color.addRGBPoint(255, ...rgb);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(0, 1);
  opacity.addPoint(255, 1);
  volume.getProperty().setRGBTransferFunction(0, color);
  volume.getProperty().setScalarOpacity(0, opacity);
  return volume;
}

function cropColumns({ data }, x, width) {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const context = canvas.getContext('2d');
  context.putImageData(new ImageData(data, SIZE, SIZE), 0, 0);
  return context.getImageData(x, 0, width, SIZE);
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'renderers side by side show the volumes they show alone',
  async (context) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { addRenderer, capture } = await createScene(gc, context);
      const renderers = [0, 0.5].map((left, i) => {
        const renderer = addRenderer({
          viewport: [left, 0, left + 0.5, 1],
          background: [0, 0, 0.5],
        });
        const volume = createVolume(gc);
        volume.setScale(1, 1 + i, 1);
        renderer.addVolume(volume);
        renderer.getActiveCamera().azimuth(30);
        renderer.resetCamera();
        return renderer;
      });
      const together = await capture();

      for (let i = 0; i < 2; i++) {
        const other = renderers[1 - i];
        other.setDraw(false);
        const alone = cropColumns(await capture(), i * HALF, HALF);
        other.setDraw(true);
        expect(pixelAt(alone, HALF / 2, HALF)).not.toEqual(
          pixelAt(alone, 1, 1)
        );
        expect(
          countDifferingPixels(cropColumns(together, i * HALF, HALF), alone)
        ).toBe(0);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

// Makes the pass draw one volume at a time. It reserves five textures and
// samples one per volume.
function limitDrawsToOneVolume(view) {
  const device = view.getDevice().getHandle();
  Object.defineProperty(device, 'limits', {
    value: { maxSampledTexturesPerShaderStage: 6 },
  });
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'every volume shows when one draw cannot sample them all',
  async (context) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { view, addRenderer, capture } = await createScene(gc, context);
      limitDrawsToOneVolume(view);
      const renderer = addRenderer({ background: [0, 0, 0] });
      lookAtOrigin(renderer, 24);
      const colors = [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ];
      colors.forEach((rgb, i) => {
        const volume = createSolidVolume(gc, rgb);
        volume.setPosition(8 * (i - 1), 0, 0);
        renderer.addVolume(volume);
      });

      const image = await capture();
      const shown = colors.map((_, i) =>
        pixelAt(image, Math.floor(((i + 0.5) * SIZE) / 3), HALF)
      );
      expect(shown).toEqual(
        colors.map((rgb) => [...rgb, 1].map((v) => 255 * v))
      );
    } finally {
      gc.releaseResources();
    }
  }
);

function swapRedAndGreen(quad) {
  const replacements = quad.getShaderReplacements();
  const replaceOutput = replacements.get('replaceShaderRenderEncoder');
  replacements.set('replaceShaderRenderEncoder', (hash, pipeline, input) => {
    const description = pipeline.getShaderDescription('fragment');
    const tag = '//VTK::RenderEncoder::Impl';
    description.setCode(
      vtkWebGPUShaderCache.substitute(description.getCode(), tag, [
        'computedColor = computedColor.grba;',
        tag,
      ]).result
    );
    replaceOutput(hash, pipeline, input);
  });
}

// Casts the volumes with red and green swapped, with a quad of its own if there
// is one
function useSwappingPass(gc, view, quad) {
  const pass = macro.newInstance((publicAPI, model, initialValues) => {
    vtkWebGPUVolumePass.extend(publicAPI, model, initialValues);
    const superInitialize = publicAPI.initialize;
    publicAPI.initialize = (viewNode) => {
      superInitialize(viewNode);
      if (model.isPrepared) {
        return;
      }
      model.isPrepared = true;
      if (quad) {
        quad.setDevice(viewNode.getDevice());
        quad.setTextureViews(model.fullScreenQuad.getTextureViews());
        model.fullScreenQuad = quad;
      }
      swapRedAndGreen(model.fullScreenQuad);
    };
  })();
  view.getRenderPasses()[0].setVolumePass(gc.registerResource(pass));
}

it.skipIf(!__VTK_TEST_WEBGPU__).for([
  ['the quad of the pass', () => null],
  ['a quad of its own', () => vtkWebGPUVolumePassFSQ.newInstance()],
])(
  'an application changes how volumes are cast with %s',
  async ([, createQuad], context) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { view, addRenderer, capture } = await createScene(gc, context);
      useSwappingPass(gc, view, createQuad());

      const renderer = addRenderer({ background: [0, 0, 0] });
      lookAtOrigin(renderer, 16);
      renderer.addVolume(createSolidVolume(gc, [1, 0, 0]));
      for (let frame = 0; frame < 2; frame++) {
        const image = await capture();
        expect(pixelAt(image, HALF, HALF)).toEqual([0, 255, 0, 255]);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).for([
  ['the quad of the pass', () => null],
  ['a quad of its own', () => vtkWebGPUVolumePassFSQ.newInstance()],
])(
  'an application changes how the volumes of every renderer are cast with %s',
  async ([, createQuad], context) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { view, addRenderer, capture } = await createScene(gc, context);
      useSwappingPass(gc, view, createQuad());
      const renderers = [0, 1].map(() => {
        const renderer = addRenderer({ background: [0, 0, 0] });
        lookAtOrigin(renderer, 16);
        renderer.addVolume(createSolidVolume(gc, [1, 0, 0]));
        return renderer;
      });
      // One set of uniforms allows one of them in each frame
      for (let frame = 0; frame < 4; frame++) {
        renderers.forEach((renderer, i) => renderer.setDraw(i === frame % 2));
        expect(pixelAt(await capture(), HALF, HALF)).toEqual([0, 255, 0, 255]);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

const newOwnRenderer = macro.newInstance((publicAPI, model, initialValues) => {
  vtkRenderer.extend(publicAPI, model, initialValues);
  model.classHierarchy.push('vtkOwnRenderer');
});

registerOverride(
  'vtkOwnRenderer',
  macro.newInstance((publicAPI, model, initialValues) => {
    vtkWebGPURenderer.extend(publicAPI, model, initialValues);
    publicAPI.updateUBO = () => {
      const matrices = model.webgpuCamera.getKeyMatrices(publicAPI);
      ['wcvc', 'scpc', 'pcsc', 'scvc', 'vcpc'].forEach((name) =>
        model.UBO.setArray(`${name.toUpperCase()}Matrix`, matrices[name])
      );
      model.UBO.setArray('WCVCNormals', matrices.normalMatrix);
      const { usize, vsize, lowerLeftU, lowerLeftV } =
        publicAPI.getYInvertedTiledSizeAndOrigin();
      model.UBO.setArray('viewportSize', [usize, vsize]);
      model.UBO.setArray('viewportOrigin', [lowerLeftU, lowerLeftV]);
      model.UBO.setValue('cameraParallel', true);
      model.UBO.sendIfNeeded(model._parent.getDevice());
    };
  })
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a mesh hides the volume behind it when an application writes the uniforms of the renderer',
  async (context) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { addRenderer, capture } = await createScene(gc, context);
      const renderer = addRenderer({ background: [0, 0, 0] }, newOwnRenderer);
      lookAtOrigin(renderer, 16);
      renderer.addVolume(createSolidVolume(gc, [1, 0, 0]));
      // In front of the left half
      const plane = gc.registerResource(
        vtkPlaneSource.newInstance({
          origin: [-8, -8, 5],
          point1: [0, -8, 5],
          point2: [-8, 8, 5],
        })
      );
      const mapper = gc.registerResource(vtkMapper.newInstance());
      mapper.setInputConnection(plane.getOutputPort());
      const actor = gc.registerResource(vtkActor.newInstance());
      actor.setMapper(mapper);
      actor.getProperty().setColor(0, 1, 0);
      actor.getProperty().setLighting(false);
      renderer.addActor(actor);

      const image = await capture();
      expect(pixelAt(image, HALF - 20, HALF)).toEqual([0, 255, 0, 255]);
      expect(pixelAt(image, HALF + 20, HALF)).toEqual([255, 0, 0, 255]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'an application changes the vertex shader that casts the volumes of every renderer',
  async (context) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { view, addRenderer, capture } = await createScene(gc, context);
      const pass = macro.newInstance((publicAPI, model, initialValues) => {
        vtkWebGPUVolumePass.extend(publicAPI, model, initialValues);
        const superInitialize = publicAPI.initialize;
        publicAPI.initialize = (viewNode) => {
          superInitialize(viewNode);
          const quad = model.fullScreenQuad;
          const template = quad.getVertexShaderTemplate();
          if (!template.includes('+= 4.0')) {
            // Moves the quad out of the image
            quad.setVertexShaderTemplate(
              template.replace(
                'return output;',
                'output.Position.x += 4.0; return output;'
              )
            );
          }
        };
      })();
      view.getRenderPasses()[0].setVolumePass(gc.registerResource(pass));
      const renderers = [0, 1].map((blendMode) => {
        const renderer = addRenderer({ background: [0, 0, 0] });
        lookAtOrigin(renderer, 16);
        const volume = createSolidVolume(gc, [1, 0, 0]);
        volume.getMapper().setBlendMode(blendMode);
        renderer.addVolume(volume);
        return renderer;
      });
      for (let frame = 0; frame < 2; frame++) {
        renderers.forEach((renderer, i) => renderer.setDraw(i === frame));
        expect(pixelAt(await capture(), HALF, HALF)).toEqual([0, 0, 0, 255]);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

// A volume that reaches past every edge of the view, cast at a tenth of the
// size while the interactor animates.
async function createAnimatedScene(gc, context) {
  const { addRenderer, ...scene } = await createScene(gc, context);
  const renderer = addRenderer({ background: [0, 0, 1] });
  lookAtOrigin(renderer, 6);
  const volume = createSolidVolume(gc, [1, 0, 0]);
  volume.getMapper().setAutoAdjustSampleDistances(true);
  volume.getMapper().setInitialInteractionScale(100);
  renderer.addVolume(volume);
  return { ...scene, renderer, volume };
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a volume that fills the view reaches its edges while it is cast small',
  async (context) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { interactor, capture } = await createAnimatedScene(gc, context);
      interactor.requestAnimation('test');
      const { data } = await capture();
      interactor.cancelAnimation('test', true);
      const colors = new Set(new Uint32Array(data.buffer));
      expect(Array.from(colors)).toEqual([0xff0000ff]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'an animation draws every frame after its only volume is removed',
  async (context) => {
    const gc = testUtils.createGarbageCollector();
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const nextFrame = () =>
      new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });
    try {
      const { view, interactor, renderer, volume } = await createAnimatedScene(
        gc,
        context
      );
      interactor.requestAnimation('test');
      await nextFrame();
      renderer.removeVolume(volume);
      await nextFrame();

      // The next frame starts with an update of the frame rate.
      now.mockReturnValue(3000);
      renderer.setBackground(0, 1, 0);
      await nextFrame();
      const canvas = document.createElement('canvas');
      const pixels = canvas.getContext('2d');
      pixels.drawImage(view.getCanvas(), 0, 0);
      expect(Array.from(pixels.getImageData(9, 9, 1, 1).data)).toEqual([
        0, 255, 0, 255,
      ]);
      interactor.cancelAnimation('test', true);
    } finally {
      now.mockRestore();
      gc.releaseResources();
    }
  }
);
