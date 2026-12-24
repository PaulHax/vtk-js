import { expect, onTestFinished } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkForwardPass from 'vtk.js/Sources/Rendering/OpenGL/ForwardPass';
import vtkGenericRenderWindow from 'vtk.js/Sources/Rendering/Misc/GenericRenderWindow';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkVolume from 'vtk.js/Sources/Rendering/Core/Volume';
import vtkVolumeMapper from 'vtk.js/Sources/Rendering/Core/VolumeMapper';
import supportsNorm16Linear from 'vtk.js/Sources/Rendering/OpenGL/Texture/supportsNorm16Linear';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';

// A pass-through filter that throws while failing, the way a pipeline stage
// that meets bad data throws out of the render that updates it.
export function createFailingFilter(gc) {
  const publicAPI = {};
  const model = { failing: false, failures: 0 };
  macro.obj(publicAPI, model);
  macro.algo(publicAPI, model, 1, 1);
  macro.setGet(publicAPI, model, ['failing']);
  macro.get(publicAPI, model, ['failures']);
  publicAPI.requestData = (inData, outData) => {
    if (model.failing) {
      model.failures += 1;
      throw new Error('filter failed');
    }
    outData[0] = inData[0];
  };
  return gc.registerResource(publicAPI);
}

// An opacity below one routes the actor through the translucent pass, which
// owns a framebuffer and its attachments. A filter, when given, sits between
// the cone and the mapper.
export function createConeActor(
  gc,
  { opacity = 1, center = [0, 0, 0], filter = null } = {}
) {
  const cone = gc.registerResource(vtkConeSource.newInstance({ center }));
  const mapper = gc.registerResource(vtkMapper.newInstance());
  if (filter) {
    filter.setInputConnection(cone.getOutputPort());
  }
  mapper.setInputConnection((filter ?? cone).getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setOpacity(opacity);
  return actor;
}

export function createVolume(gc) {
  const sideLen = 16;
  const imageData = vtkImageData.newInstance();
  imageData.setExtent(0, sideLen - 1, 0, sideLen - 1, 0, sideLen - 1);
  const scalars = vtkDataArray.newInstance({
    name: 'scalars',
    numberOfComponents: 1,
    values: Float32Array.from(
      { length: sideLen ** 3 },
      (_, i) => (i % sideLen) / sideLen
    ),
  });
  imageData.getPointData().setScalars(scalars);

  const mapper = gc.registerResource(vtkVolumeMapper.newInstance());
  mapper.setInputData(imageData);

  const volume = gc.registerResource(vtkVolume.newInstance());
  volume.setMapper(mapper);

  const color = gc.registerResource(vtkColorTransferFunction.newInstance());
  color.addRGBPoint(0.0, 0.0, 0.0, 0.0);
  color.addRGBPoint(1.0, 1.0, 0.5, 0.3);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(0.0, 0.0);
  opacity.addPoint(1.0, 1.0);
  volume.getProperty().setRGBTransferFunction(0, color);
  volume.getProperty().setScalarOpacity(0, opacity);

  return volume;
}

// The image the next render draws, or null when that render draws nothing.
// A capture settles inside the render that draws it.
export async function renderToImage(
  view,
  render = () => view.getRenderable().render()
) {
  const image = view.captureNextImage();
  await render();
  return Promise.race([image, null]);
}

// A render that throws must not change what the renders after it draw. The
// render before the throw uses another background, so an image left on the
// canvas cannot pass for a new one. setFailing(true) makes the next render
// throw 'filter failed'.
export async function expectSameImageAfterRenderThrows(
  { renderer, renderWindow, view },
  setFailing
) {
  const background = renderer.getBackground();
  const expected = view.captureNextImage();
  renderWindow.render();
  renderer.setBackground(1, 0, 0);
  renderWindow.render();

  setFailing(true);
  expect(() => renderWindow.render()).toThrow('filter failed');

  setFailing(false);
  renderer.setBackground(background);
  expect(await renderToImage(view)).toBe(await expected);
}

// A tracked view that has rendered an empty scene: any count beyond
// emptySceneObjects belongs to the code under test.
export function createTrackedRenderView(gc, initialValues = {}) {
  // The first scalar texture in a page runs this probe, which leaves a texture
  // on a context of its own. Run it before that texture can be counted.
  supportsNorm16Linear();
  const tracker = testUtils.trackWebGLObjects();
  const genericRenderWindow = gc.registerResource(
    vtkGenericRenderWindow.newInstance({
      listenWindowResize: false,
      ...initialValues,
    })
  );
  genericRenderWindow.setContainer(testUtils.createRenderContainer(gc));
  genericRenderWindow.resize();
  const renderer = genericRenderWindow.getRenderer();
  const renderWindow = genericRenderWindow.getRenderWindow();
  const view = genericRenderWindow.getApiSpecificRenderWindow();
  renderWindow.render();
  const emptySceneObjects = tracker.count();
  return { tracker, renderer, renderWindow, view, emptySceneObjects };
}

// RGBA at the center of the WebGL view's current drawing buffer
export function readCenterPixel(view) {
  const gl = view.getContext();
  const [width, height] = view.getSize();
  const pixel = new Uint8Array(4);
  gl.readPixels(
    Math.floor(width / 2),
    Math.floor(height / 2),
    1,
    1,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    pixel
  );
  return pixel;
}

// A view whose prop throws from its mapper once the filter fails. Forcing
// opacity keeps the pass that sorts props off the mapper, so the mapper first
// updates its input, and throws, while it draws.
export function createFailingScene(
  gc,
  createProp = (propGc, filter) => createConeActor(propGc, { filter })
) {
  const scene = createTrackedRenderView(gc);
  const filter = createFailingFilter(gc);
  const prop = createProp(gc, filter);
  prop.setForceOpaque(true);
  scene.renderer.addActor(prop);
  scene.renderer.resetCamera();
  return { ...scene, filter };
}

// Releasing a mapper's resources must leave no GPU object behind and must not
// change what the next render draws.
export async function expectSameImageAfterRelease(createActor) {
  const gc = testUtils.createGarbageCollector();
  const { tracker, renderer, renderWindow, view, emptySceneObjects } =
    createTrackedRenderView(gc);

  const actor = createActor(gc);
  renderer.addActor(actor);
  renderer.resetCamera();
  const beforeRelease = view.captureNextImage();
  renderWindow.render();
  expect(tracker.count()).toBeGreaterThan(emptySceneObjects);

  view.getViewNodeFor(actor.getMapper()).releaseGraphicsResources(view);
  expect(tracker.count()).toBe(emptySceneObjects);

  const afterRelease = view.captureNextImage();
  renderWindow.render();
  expect(tracker.count()).toBeGreaterThan(emptySceneObjects);
  expect(await afterRelease).toBe(await beforeRelease);

  gc.releaseResources();
}

// Releasing a WebGPU view must not change what it draws next, nor raise a
// validation error. The view keeps its device only when an application owns
// the configuration.
export async function expectSameWebGPUImageAfterRelease(
  createActor,
  { keepDevice }
) {
  const viewValues = {};
  if (keepDevice) {
    const configuration = vtkWebGPUConfiguration.newInstance();
    viewValues.webGPUConfiguration = configuration;
    // Runs after the garbage collector has deleted the view
    onTestFinished(() => {
      configuration.finalize();
      configuration.delete();
    });
  }

  const gc = testUtils.createGarbageCollector();
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  // Draw the actor alone, without a background
  renderer.setPreserveColorBuffer(true);
  renderer.addActor(createActor(gc));
  renderer.resetCamera();
  const view = gc.registerResource(
    renderWindow.newAPISpecificView('WebGPU', viewValues)
  );
  view.setContainer(testUtils.createRenderContainer(gc));
  renderWindow.addView(view);
  view.setSize(200, 200);

  // The view gets its device from the configuration on the first render, and
  // again on the first render after the release.
  async function renderFirstFrame() {
    let device;
    const subscription = view.onInitialized(() => {
      subscription.unsubscribe();
      device = view.getDevice().getHandle();
      device.pushErrorScope('validation');
    });
    const captured = view.captureNextImage();
    renderWindow.render();
    const image = await testUtils.getImageDataFromURI(await captured);
    const error = await device.popErrorScope();
    expect(error?.message).toBeUndefined();
    return { device, image };
  }

  const before = await renderFirstFrame();
  const colors = new Set(new Uint32Array(before.image.data.buffer));
  expect(colors.size).toBeGreaterThan(2);

  view.releaseGraphicsResources();

  const after = await renderFirstFrame();
  expect(after.device === before.device).toBe(keepDevice);
  expect(countDifferingPixels(after.image, before.image)).toBe(0);
}

// A post processing pass renders its delegate into a framebuffer it owns.
// Translucency puts resources on the delegated forward pass too, so releasing
// one has to reach through the delegate chain and not just the pass itself.
export function usePostProcessingPass(gc, view, createPass) {
  const pass = createPass(gc);
  pass.setDelegates([gc.registerResource(vtkForwardPass.newInstance())]);
  view.setRenderPasses([pass]);
  return pass;
}

// Deleting a view that renders through a post processing pass must leave no
// GPU object behind.
export function expectPassResourcesFreedOnDelete(createPass) {
  const gc = testUtils.createGarbageCollector();
  const { tracker, renderer, renderWindow, view, emptySceneObjects } =
    createTrackedRenderView(gc);

  usePostProcessingPass(gc, view, createPass);
  renderer.addActor(createConeActor(gc, { opacity: 0.5 }));
  renderer.resetCamera();
  renderWindow.render();
  expect(tracker.count()).toBeGreaterThan(emptySceneObjects);

  gc.releaseResources();
  expect(tracker.count()).toBe(0);
}

// Releasing a view's render pass resources must not change what it draws next.
export async function expectSameImageAfterPassRelease(createPass) {
  const gc = testUtils.createGarbageCollector();
  const { tracker, renderer, renderWindow, view, emptySceneObjects } =
    createTrackedRenderView(gc);

  usePostProcessingPass(gc, view, createPass);
  renderer.addActor(createConeActor(gc, { opacity: 0.5 }));
  renderer.resetCamera();

  const beforeRelease = view.captureNextImage();
  renderWindow.render();
  expect(tracker.count()).toBeGreaterThan(emptySceneObjects);

  view.releaseGraphicsResources();

  const afterRelease = view.captureNextImage();
  renderWindow.render();
  expect(await afterRelease).toBe(await beforeRelease);

  gc.releaseResources();
}

// A pass has to draw the picture of its delegates in every frame, not only in
// the first one.
export async function expectPassDrawsEveryFrame(createPass) {
  const gc = testUtils.createGarbageCollector();
  function createScene() {
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    usePostProcessingPass(gc, view, createPass);
    const cone = createConeActor(gc);
    renderer.addActor(cone);
    renderer.resetCamera();
    return (angle) => {
      cone.setOrientation(0, 0, angle);
      const image = view.captureNextImage();
      renderWindow.render();
      return image;
    };
  }
  const turned = await createScene()(90);

  const draw = createScene();
  expect(await draw(0)).not.toBe(turned);
  expect(await draw(90)).toBe(turned);
  gc.releaseResources();
}

// A prop that throws while the forward pass draws it into the depth buffer
// must draw its colors again once the renders after it capture no depth.
export async function expectColorsAfterDepthPassThrows(createProp) {
  const gc = testUtils.createGarbageCollector();
  const scene = createFailingScene(gc, createProp);
  // a volume makes the forward pass capture depth, only on the failing render
  const volume = createVolume(gc);
  await expectSameImageAfterRenderThrows(scene, (failing) => {
    if (failing) {
      scene.renderer.addVolume(volume);
    } else {
      scene.renderer.removeVolume(volume);
    }
    scene.filter.setFailing(failing);
  });
  gc.releaseResources();
}
