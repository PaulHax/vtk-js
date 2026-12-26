import { it, expect, onTestFinished } from 'vitest';

import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import vtkSkybox from 'vtk.js/Sources/Rendering/Core/Skybox';
import vtkSphereMapper from 'vtk.js/Sources/Rendering/Core/SphereMapper';
import vtkStickMapper from 'vtk.js/Sources/Rendering/Core/StickMapper';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';
import vtkVolume from 'vtk.js/Sources/Rendering/Core/Volume';
import vtkVolumeMapper from 'vtk.js/Sources/Rendering/Core/VolumeMapper';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';

const VIEW_SIZE = 64;

function createCheckerTexture(gc) {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const context = canvas.getContext('2d');
  context.fillStyle = 'rgb(255, 0, 0)';
  context.fillRect(0, 0, 16, 16);
  context.fillStyle = 'rgb(0, 0, 255)';
  context.fillRect(0, 0, 8, 8);
  context.fillRect(8, 8, 8, 8);
  const texture = gc.registerResource(vtkTexture.newInstance());
  texture.setJsImageData(context.getImageData(0, 0, 16, 16));
  return texture;
}

// Draws three points with a mapper that gives each of them the same radius.
function addPointActor(gc, renderer, mapper) {
  const polyData = gc.registerResource(vtkPolyData.newInstance());
  polyData
    .getPoints()
    .setData(new Float32Array([-1, 0, 0, 0, 0, 0, 1, 0, 0]), 3);
  polyData.getPointData().addArray(
    vtkDataArray.newInstance({
      name: 'orientation',
      numberOfComponents: 3,
      values: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
    })
  );
  mapper.setInputData(polyData);
  mapper.setRadius(0.4);
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(gc.registerResource(mapper));
  renderer.addActor(actor);
  // The bounds of the points leave out the radius.
  renderer.resetCamera([-1.5, 1.5, -0.5, 0.5, -0.5, 0.5]);
}

const scenes = {
  'a solid background': (gc, renderer) => {
    renderer.setBackground(0.2, 0.4, 0.6);
  },

  'a gradient background': (gc, renderer) => {
    renderer.setBackground(0.9, 0.1, 0.1);
    renderer.setBackground2(0.1, 0.1, 0.9);
    renderer.setGradientBackground(true);
  },

  'a textured background': (gc, renderer) => {
    renderer.setBackgroundTexture(createCheckerTexture(gc));
    renderer.setTexturedBackground(true);
  },

  'a lit polydata actor': (gc, renderer) => {
    const source = gc.registerResource(
      vtkConeSource.newInstance({ resolution: 12 })
    );
    const mapper = gc.registerResource(vtkMapper.newInstance());
    mapper.setInputConnection(source.getOutputPort());
    const actor = gc.registerResource(vtkActor.newInstance());
    actor.setMapper(mapper);
    actor.getProperty().setColor(0.9, 0.6, 0.2);
    renderer.addActor(actor);
    renderer.resetCamera();
  },

  'a textured polydata actor': (gc, renderer) => {
    const source = gc.registerResource(vtkPlaneSource.newInstance());
    const mapper = gc.registerResource(vtkMapper.newInstance());
    mapper.setInputConnection(source.getOutputPort());
    const actor = gc.registerResource(vtkActor.newInstance());
    actor.setMapper(mapper);
    actor.addTexture(createCheckerTexture(gc));
    renderer.addActor(actor);
    renderer.resetCamera();
  },

  'a transmissive polydata actor': (gc, renderer) => {
    renderer.setBackground(0.2, 0.4, 0.6);
    const source = gc.registerResource(
      vtkConeSource.newInstance({ resolution: 12 })
    );
    const mapper = gc.registerResource(vtkMapper.newInstance());
    mapper.setInputConnection(source.getOutputPort());
    const actor = gc.registerResource(vtkActor.newInstance());
    actor.setMapper(mapper);
    actor.getProperty().setOpacity(0.5);
    actor.getProperty().setTransmissionFactor(0.5);
    renderer.addActor(actor);
    renderer.resetCamera();
  },

  'spheres of one radius': (gc, renderer) => {
    addPointActor(gc, renderer, vtkSphereMapper.newInstance());
  },

  'sticks of one radius': (gc, renderer) => {
    const mapper = vtkStickMapper.newInstance({ length: 0.8 });
    mapper.setOrientationArray('orientation');
    addPointActor(gc, renderer, mapper);
  },

  'a resliced image': (gc, renderer) => {
    const mapper = gc.registerResource(vtkImageResliceMapper.newInstance());
    mapper.setInputData(testUtils.createImage([16, 16, 16], [1, 1, 1]));
    const slicePlane = gc.registerResource(vtkPlane.newInstance());
    slicePlane.setOrigin(7.5, 7.5, 7.5);
    slicePlane.setNormal(0, 0, 1);
    mapper.setSlicePlane(slicePlane);
    const actor = gc.registerResource(vtkImageSlice.newInstance());
    actor.setMapper(mapper);
    actor.getProperty().setColorWindow(255);
    actor.getProperty().setColorLevel(127.5);
    renderer.addActor(actor);
    renderer.resetCamera();
  },

  'a volume': (gc, renderer) => {
    // Each device randomizes the ray jitter. A uniform volume under maximum
    // intensity projection renders the same for any jitter.
    const image = gc.registerResource(vtkImageData.newInstance());
    image.setDimensions(8, 8, 8);
    image.getPointData().setScalars(
      vtkDataArray.newInstance({
        numberOfComponents: 1,
        values: new Uint8Array(8 * 8 * 8).fill(200),
      })
    );
    const mapper = gc.registerResource(vtkVolumeMapper.newInstance());
    mapper.setInputData(image);
    mapper.setBlendModeToMaximumIntensity();
    const actor = gc.registerResource(vtkVolume.newInstance());
    actor.setMapper(mapper);
    const color = gc.registerResource(vtkColorTransferFunction.newInstance());
    color.addRGBPoint(0, 0, 0, 1);
    color.addRGBPoint(255, 1, 1, 0);
    const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
    opacity.addPoint(0, 0);
    opacity.addPoint(255, 1);
    actor.getProperty().setRGBTransferFunction(0, color);
    actor.getProperty().setScalarOpacity(0, opacity);
    renderer.addVolume(actor);
    renderer.getActiveCamera().azimuth(30);
    renderer.getActiveCamera().elevation(20);
    renderer.resetCamera();
  },

  'a skybox': (gc, renderer) => {
    const actor = gc.registerResource(vtkSkybox.newInstance());
    actor.setFormat('background');
    actor.addTexture(createCheckerTexture(gc));
    renderer.addActor(actor);
  },
};

const FLAT_SCENES = ['a solid background'];
const DEVICE_LOSS_SCENES = ['a textured polydata actor', 'a resliced image'];

function createScene(gc, build, viewValues = {}) {
  const container = testUtils.createRenderContainer(gc, VIEW_SIZE);
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  build(gc, renderer);

  const view = gc.registerResource(
    renderWindow.newAPISpecificView('WebGPU', viewValues)
  );
  view.setContainer(container);
  renderWindow.addView(view);
  view.setSize(VIEW_SIZE, VIEW_SIZE);
  // The volume pass reads the animation state of the interactor. Enabling the
  // interactor, unlike initializing it, does not render.
  const interactor = gc.registerResource(
    vtkRenderWindowInteractor.newInstance()
  );
  interactor.setView(view);
  interactor.setEnabled(true);
  return { renderWindow, view };
}

// Renders one frame on the next device of a view. By default the view holds no
// device and gets one from a render. Resolves with the frame and the first
// validation error raised on that device.
async function renderOnAcquiredDevice(
  { renderWindow, view },
  startFrame = renderWindow.render
) {
  let device;
  const subscription = view.onInitialized(() => {
    subscription.unsubscribe();
    device = view.getDevice().getHandle();
    device.pushErrorScope('validation');
  });
  const capture = view.captureNextImage();
  startFrame();
  const { data } = await testUtils.getImageDataFromURI(await capture);
  const error = await device.popErrorScope();
  return { device, pixels: data, validationError: error?.message };
}

function countDifferingPixels(a, b) {
  let count = a.length === b.length ? 0 : Infinity;
  for (let i = 0; i < a.length && i < b.length; i += 4) {
    if (
      a[i] !== b[i] ||
      a[i + 1] !== b[i + 1] ||
      a[i + 2] !== b[i + 2] ||
      a[i + 3] !== b[i + 3]
    ) {
      count++;
    }
  }
  return count;
}

function countOpaquePixels(pixels) {
  let count = 0;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] === 255) {
      count++;
    }
  }
  return count;
}

function isFlat(pixels) {
  for (let i = 4; i < pixels.length; i++) {
    if (pixels[i] !== pixels[i % 4]) {
      return false;
    }
  }
  return true;
}

async function renderFirstFrame(scene, name) {
  const first = await renderOnAcquiredDevice(scene);
  expect(first.validationError).toBeUndefined();
  expect(countOpaquePixels(first.pixels)).toBe(VIEW_SIZE * VIEW_SIZE);
  expect(isFlat(first.pixels)).toBe(FLAT_SCENES.includes(name));
  return first;
}

function expectSameFrame(first, second) {
  expect(second.validationError).toBeUndefined();
  expect(countDifferingPixels(first.pixels, second.pixels)).toBe(0);
}

Object.entries(scenes).forEach(([name, build]) => {
  it.skipIf(!__VTK_TEST_WEBGPU__)(
    `Test WebGPU renders ${name} again after releasing graphics resources`,
    async () => {
      const gc = testUtils.createGarbageCollector();
      const scene = createScene(gc, build);
      const first = await renderFirstFrame(scene, name);

      scene.view.releaseGraphicsResources();

      const second = await renderOnAcquiredDevice(scene);
      expect(second.device).not.toBe(first.device);
      expectSameFrame(first, second);
    }
  );
});

DEVICE_LOSS_SCENES.forEach((name) => {
  it.skipIf(!__VTK_TEST_WEBGPU__)(
    `Test WebGPU renders ${name} again after its device is destroyed`,
    async () => {
      const gc = testUtils.createGarbageCollector();
      const scene = createScene(gc, scenes[name]);
      const first = await renderFirstFrame(scene, name);

      const deviceLost = new Promise((resolve) => {
        scene.view.onDeviceLost(resolve);
      });
      allowLogs('warn', /WebGPU device lost/);
      first.device.destroy();
      expect((await deviceLost).reason).toBe('destroyed');

      const second = await renderOnAcquiredDevice(scene);
      expect(second.device).not.toBe(first.device);
      expectSameFrame(first, second);
    }
  );
});

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU renders a lit polydata actor again by itself after a device loss',
  async () => {
    const name = 'a lit polydata actor';
    const gc = testUtils.createGarbageCollector();
    const scene = createScene(gc, scenes[name]);
    const first = await renderFirstFrame(scene, name);

    allowLogs('warn', /WebGPU device lost/);
    // A test can only lose a device with destroy(), and the view does not
    // recover from a loss with that reason until the next render.
    const second = await renderOnAcquiredDevice(scene, () =>
      scene.view.getDevice().invokeDeviceLost({
        info: { reason: 'unknown', message: 'Simulated device loss.' },
      })
    );
    expect(second.device).not.toBe(first.device);
    expectSameFrame(first, second);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU picks an actor again after releasing graphics resources',
  async () => {
    const name = 'a lit polydata actor';
    const gc = testUtils.createGarbageCollector();
    const scene = createScene(gc, scenes[name]);
    await renderFirstFrame(scene, name);

    // The view keeps one selector and does not track the ones that it creates
    // for others, such as a widget manager.
    const { renderWindow, view } = scene;
    const ownSelector = view.getSelector();
    const createdSelector = gc.registerResource(view.createSelector());
    createdSelector.setCaptureZValues(true);
    const countPickedPixels = async (selector) => {
      const [renderer] = renderWindow.getRenderers();
      const last = VIEW_SIZE - 1;
      const nodes = await selector.selectAsync(renderer, 0, 0, last, last);
      return nodes.map((node) => node.getProperties().pixelCount);
    };
    const picked = await countPickedPixels(ownSelector);
    expect(picked).toHaveLength(1);
    expect(await countPickedPixels(createdSelector)).toEqual(picked);

    const pickedDuringRelease = countPickedPixels(createdSelector);
    view.releaseGraphicsResources();
    await expect(pickedDuringRelease).rejects.toThrow();

    expect(await countPickedPixels(ownSelector)).toEqual(picked);
    expect(await countPickedPixels(createdSelector)).toEqual(picked);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU renders a textured polydata actor again on the device of a shared configuration',
  async () => {
    const name = 'a textured polydata actor';
    const configuration = vtkWebGPUConfiguration.newInstance();
    onTestFinished(() => {
      configuration.finalize();
      configuration.delete();
    });
    const gc = testUtils.createGarbageCollector();
    const scene = createScene(gc, scenes[name], {
      webGPUConfiguration: configuration,
    });
    const first = await renderFirstFrame(scene, name);

    scene.view.releaseGraphicsResources();

    const second = await renderOnAcquiredDevice(scene);
    expect(second.device).toBe(first.device);
    expectSameFrame(first, second);
  }
);
