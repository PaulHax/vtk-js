import { it, expect, vi, afterEach, onTestFinished } from 'vitest';
import macro, { setLoggerFunction } from 'vtk.js/Sources/macros';
import testUtils, { centerPixel } from 'vtk.js/Sources/Testing/testUtils';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkBoundingBox from 'vtk.js/Sources/Common/DataModel/BoundingBox';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageCPRMapper from 'vtk.js/Sources/Rendering/Core/ImageCPRMapper';
import vtkImageMapper from 'vtk.js/Sources/Rendering/Core/ImageMapper';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkVolume from 'vtk.js/Sources/Rendering/Core/Volume';
import vtkVolumeMapper from 'vtk.js/Sources/Rendering/Core/VolumeMapper';

const webGPU = __VTK_TEST_WEBGPU__;

afterEach(() => vi.restoreAllMocks());

async function createScene(gc) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(
    renderWindow.newAPISpecificView(webGPU ? 'WebGPU' : 'WebGL')
  );
  view.setContainer(testUtils.createRenderContainer(gc));
  view.setSize(128, 128);
  renderWindow.addView(view);
  await view.initialize();
  const interactor = gc.registerResource(
    vtkRenderWindowInteractor.newInstance()
  );
  interactor.setView(view);
  renderWindow.setInteractor(interactor);
  interactor.enable();
  const capture = async () => {
    const image = view.captureNextImage();
    renderWindow.render();
    return image;
  };
  return { renderer, renderWindow, view, capture };
}

// The first input draws in red, the second one in green.
function createProp(gc, kind, images) {
  const Mapper = {
    image: vtkImageMapper,
    reslice: vtkImageResliceMapper,
    volume: vtkVolumeMapper,
    cpr: vtkImageCPRMapper,
  }[kind];
  const mapper = gc.registerResource(Mapper.newInstance());
  images.forEach((image) => mapper.addInputData(image));
  if (kind === 'image') mapper.setKSlice(4);
  if (kind === 'reslice') {
    mapper.setSlicePlane(
      gc.registerResource(
        vtkPlane.newInstance({
          origin: [4, 4, 4],
          normal: [0, 0, 1],
        })
      )
    );
  }
  if (kind === 'cpr') {
    const centerline = gc.registerResource(vtkPolyData.newInstance());
    centerline.getPoints().setData(Float32Array.of(4, 4, 0, 4, 4, 7));
    centerline.getLines().setData(Uint16Array.of(2, 0, 1));
    mapper.setCenterlineData(centerline);
    mapper.setUseUniformOrientation(true);
    mapper.setWidth(8);
  }
  const prop = gc.registerResource(
    (kind === 'volume' ? vtkVolume : vtkImageSlice).newInstance()
  );
  prop.setMapper(mapper);
  // Create the per-input properties before rendering multiple inputs.
  const colors = images.map((_, index) => {
    const color = gc.registerResource(vtkColorTransferFunction.newInstance());
    color.addRGBPoint(0, 0, 0, 0);
    color.addRGBPoint(255, index === 0 ? 1 : 0, index === 1 ? 1 : 0, 0);
    return color;
  });
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(0, 0.2);
  opacity.addPoint(255, 1);
  images.forEach((_, index) => {
    const property = prop.getProperty(index);
    if (kind === 'volume') {
      // The first valid input holds the functions of all valid inputs.
      colors.slice(index).forEach((color, component) => {
        property.setRGBTransferFunction(component, color);
        property.setScalarOpacity(component, opacity);
      });
    } else {
      property.setRGBTransferFunction(0, colors[index]);
      property.setIndependentComponents(images.length > 1);
    }
  });
  return prop;
}

it
  .skipIf(__VTK_TEST_NO_WEBGL__ && !webGPU)
  .each(
    webGPU ? ['image', 'reslice', 'cpr'] : ['image', 'reslice', 'volume', 'cpr']
  )(
  '%s draws nothing without scalars and resumes when scalars return',
  async (kind) => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, view, capture } = await createScene(gc);
    const empty = await capture();
    const image = gc.registerResource(
      testUtils.createImage([8, 8, 8], [1, 1, 1])
    );
    const scalars = image.getPointData().getScalars();
    image.getPointData().setScalars(null);
    renderer.addViewProp(createProp(gc, kind, [image]));
    expect(renderer.resetCamera()).toBe(true);
    expect(await capture()).toBe(empty);

    // The camera set up before the scalars arrived frames the image.
    image.getPointData().setScalars(scalars);
    const drawn = await capture();
    expect(drawn).not.toBe(empty);
    renderer.resetCamera();
    expect(await capture()).toBe(drawn);

    const freeTexture = webGPU
      ? vi.spyOn(globalThis.GPUTexture.prototype, 'destroy')
      : vi.spyOn(view.getContext(), 'deleteTexture');
    image.getPointData().setScalars(null);
    expect(await capture()).toBe(empty);
    expect(freeTexture).toHaveBeenCalled();
    image.getPointData().setScalars(scalars);
    expect(await capture()).toBe(drawn);
    if (!webGPU) expect(view.getContext().getError()).toBe(0);
  }
);

// The WebGPU backend draws only the first input of a volume.
it
  .skipIf(__VTK_TEST_NO_WEBGL__ && !webGPU)
  .each(webGPU ? ['reslice'] : ['reslice', 'volume'])(
  '%s keeps drawing valid inputs when another input loses its scalars',
  async (kind) => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, view, capture } = await createScene(gc);
    const images = [0, 1].map(() =>
      gc.registerResource(testUtils.createImage([8, 8, 8], [1, 1, 1]))
    );
    const arrays = images.map((image) => image.getPointData().getScalars());
    renderer.addViewProp(createProp(gc, kind, images));
    renderer.resetCamera();
    const both = await capture();
    for (const index of [0, 1]) {
      images[index].getPointData().setScalars(null);
      const pixel = centerPixel(
        await testUtils.getImageDataFromURI(await capture())
      );
      expect(pixel[index]).toBe(0);
      expect(pixel[1 - index]).toBeGreaterThan(0);
      images[index].getPointData().setScalars(arrays[index]);
      expect(await capture()).toBe(both);
      if (!webGPU) expect(view.getContext().getError()).toBe(0);
    }
  }
);

it.skipIf(!webGPU)(
  'WebGPU draws no volume while its first input has no scalars',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, view, capture } = await createScene(gc);
    const empty = await capture();
    const images = [0, 1].map(() =>
      gc.registerResource(testUtils.createImage([8, 8, 8], [1, 1, 1]))
    );
    images[0].getPointData().setScalars(null);
    const prop = createProp(gc, 'volume', images);
    renderer.addViewProp(prop);
    renderer.resetCamera();
    expect(await capture()).toBe(empty);

    // The view node owns the texture of the volume while it draws.
    const texture = view
      .getDevice()
      .getTextureManager()
      .getTextureForImageData(images[1], { owner: view.getViewNodeFor(prop) });
    expect(await capture()).toBe(empty);
    expect(texture.getHandle()).toBeNull();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__ && !webGPU)(
  'reslice reports a missing image but not one that waits for its scalars',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, capture } = await createScene(gc);
    await capture();
    const logError = vi.fn();
    setLoggerFunction('error', logError);
    onTestFinished(() => setLoggerFunction('error', console.error));
    const image = gc.registerResource(vtkImageData.newInstance());
    const prop = createProp(gc, 'reslice', [image]);
    renderer.addViewProp(prop);
    renderWindow.render();
    expect(logError).not.toHaveBeenCalledWith('No input!');
    prop.getMapper().setInputData(null);
    renderWindow.render();
    expect(logError).toHaveBeenCalledWith('No input!');
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__ || webGPU)(
  'image draws nothing once its input is deleted',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, capture } = await createScene(gc);
    const empty = await capture();
    const image = testUtils.createImage([8, 8, 8], [1, 1, 1]);
    renderer.addViewProp(createProp(gc, 'image', [image]));
    renderer.resetCamera();
    expect(await capture()).not.toBe(empty);
    image.delete();
    expect(await capture()).toBe(empty);
  }
);

// An image that waits for its scalars, and one far from it that has them.
function createPendingAndReadyImages(gc) {
  const images = [0, 1].map(() =>
    gc.registerResource(testUtils.createImage([8, 8, 8], [1, 1, 1]))
  );
  images[0].setOrigin(1000, 1000, 1000);
  images[0].getPointData().setScalars(null);
  return images;
}

it.each([
  ['reslice', vtkImageResliceMapper],
  ['volume', vtkVolumeMapper],
])(
  '%s bounds are those of a first image that waits for its scalars',
  (_, Mapper) => {
    const gc = testUtils.createGarbageCollector();
    const [pending, ready] = createPendingAndReadyImages(gc);
    const mapper = gc.registerResource(Mapper.newInstance());
    mapper.setInputData(pending, 0);
    mapper.addInputData(ready);
    expect(mapper.getBounds()).toEqual(pending.getBounds());
  }
);

it.each([
  ['reslice', vtkImageResliceMapper],
  ['volume', vtkVolumeMapper],
])(
  '%s bounds are those of another image when the first one has no points',
  (_, Mapper) => {
    const gc = testUtils.createGarbageCollector();
    const [pending, ready] = createPendingAndReadyImages(gc);
    const mapper = gc.registerResource(Mapper.newInstance());
    mapper.setInputData(gc.registerResource(vtkImageData.newInstance()), 0);
    mapper.addInputData(pending);
    mapper.addInputData(ready);
    expect(mapper.getBounds()).toEqual(ready.getBounds());
    ready.getPointData().setScalars(null);
    expect(mapper.getBounds()).toEqual(pending.getBounds());
    mapper.setInputData(null, 1);
    mapper.setInputData(null, 2);
    expect(mapper.getBounds()).toEqual(vtkBoundingBox.INIT_BOUNDS);
  }
);

it.each([
  ['reslice', vtkImageResliceMapper],
  ['volume', vtkVolumeMapper],
])('%s bounds run a filter without output once', (_, Mapper) => {
  const gc = testUtils.createGarbageCollector();
  const requestData = vi.fn();
  const createSource = macro.newInstance((publicAPI, model) => {
    macro.obj(publicAPI, model);
    macro.algo(publicAPI, model, 0, 1);
    Object.assign(publicAPI, { requestData });
  });
  const source = gc.registerResource(createSource());
  const mapper = gc.registerResource(Mapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  expect(mapper.getBounds()).toEqual(vtkBoundingBox.INIT_BOUNDS);
  expect(requestData).toHaveBeenCalledOnce();
});

it
  .skipIf(__VTK_TEST_NO_WEBGL__ && !webGPU)
  .each(webGPU ? ['reslice'] : ['reslice', 'volume'])(
  '%s camera reset before the scalars arrive frames the first image',
  async (kind) => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, capture } = await createScene(gc);
    const image = gc.registerResource(
      testUtils.createImage([8, 8, 8], [1, 1, 1])
    );
    const scalars = image.getPointData().getScalars();
    image.getPointData().setScalars(null);
    const overlay = gc.registerResource(
      testUtils.createImage([4, 4, 4], [1, 1, 1])
    );
    overlay.setOrigin(2, 2, 2);
    renderer.addViewProp(createProp(gc, kind, [image, overlay]));
    renderer.resetCamera();

    image.getPointData().setScalars(scalars);
    const drawn = await capture();
    renderer.resetCamera();
    expect(await capture()).toBe(drawn);
  }
);
