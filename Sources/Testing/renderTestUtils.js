import { expect, onTestFinished } from 'vitest';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';
import vtkForwardPass from 'vtk.js/Sources/Rendering/OpenGL/ForwardPass';
import vtkGenericRenderWindow from 'vtk.js/Sources/Rendering/Misc/GenericRenderWindow';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';

// An opacity below one routes the actor through the translucent pass, which
// owns a framebuffer and its attachments.
export function createConeActor(gc, { opacity = 1 } = {}) {
  const cone = gc.registerResource(vtkConeSource.newInstance());
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(cone.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setOpacity(opacity);
  return actor;
}

// A tracked view that has rendered an empty scene: any count beyond
// emptySceneObjects belongs to the code under test.
export function createTrackedRenderView(gc, initialValues = {}) {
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
