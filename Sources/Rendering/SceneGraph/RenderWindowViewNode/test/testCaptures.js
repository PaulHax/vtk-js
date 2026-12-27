import { expect, it, onTestFinished } from 'vitest';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import 'vtk.js/Sources/Rendering/Profiles/Geometry';
import macro from 'vtk.js/Sources/macros';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkOpenGLRenderWindow from 'vtk.js/Sources/Rendering/OpenGL/RenderWindow';
import vtkWebGPURenderWindow from 'vtk.js/Sources/Rendering/WebGPU/RenderWindow';
import { createConeActor } from 'vtk.js/Sources/Testing/renderTestUtils';
import testUtils, {
  centerPixel,
  pixelAt,
} from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 100;
const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];

const vtkView = __VTK_TEST_WEBGPU__
  ? vtkWebGPURenderWindow
  : vtkOpenGLRenderWindow;

// A cone in front of a gray background.
async function createScene(gc, newView = vtkView.newInstance) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const view = gc.registerResource(newView());
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  // A WebGPU view gets its device later.
  await view.initialize();
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderer.setBackground(0.5, 0.5, 0.5);
  renderWindow.addRenderer(renderer);
  renderer.addActor(createConeActor(gc));
  renderer.resetCamera();
  return { renderer, renderWindow, view };
}

function itOnEitherAPI(name, run, newView) {
  it.skipIf(!__VTK_TEST_WEBGPU__ && __VTK_TEST_NO_WEBGL__)(name, async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      await run(await createScene(gc, newView));
    } finally {
      gc.releaseResources();
    }
  });
}

itOnEitherAPI(
  'captures that wait at the same time get their own size and format',
  async ({ renderWindow, view }) => {
    const captures = [
      view.captureNextImage('image/png', { scale: 2 }),
      view.captureNextImage('image/png'),
      view.captureNextImage('image/png', { size: [60, 40] }),
      view.captureNextImage('image/jpeg'),
      view.captureNextImage('image/png', { scale: 2 }),
    ];
    renderWindow.render();
    const urls = await Promise.all(captures);
    expect(urls.map((url) => url.split(';')[0])).toEqual([
      'data:image/png',
      'data:image/png',
      'data:image/png',
      'data:image/jpeg',
      'data:image/png',
    ]);
    const images = await Promise.all(urls.map(testUtils.getImageDataFromURI));
    expect(images.map(({ width, height }) => [width, height])).toEqual([
      [2 * SIZE, 2 * SIZE],
      [SIZE, SIZE],
      [60, 40],
      [SIZE, SIZE],
      [2 * SIZE, 2 * SIZE],
    ]);
    expect(urls[4]).toBe(urls[0]);
    expect(view.getSize()).toEqual([SIZE, SIZE]);
  }
);

itOnEitherAPI(
  'frames are no longer read once the captures are done',
  async ({ renderWindow, view }) => {
    const captures = [
      view.captureNextImage('image/png', { scale: 2 }),
      view.captureNextImage('image/png', { scale: 2 }),
    ];
    renderWindow.render();
    await Promise.all(captures);

    let images = 0;
    view.onImageReady(() => {
      images += 1;
    });
    renderWindow.render();
    // The image of this capture comes after any image of the frame above.
    const next = view.captureNextImage();
    renderWindow.render();
    await next;
    expect(images).toBe(1);
  }
);

itOnEitherAPI(
  'a capture shows no frame from before its request',
  async ({ renderer, renderWindow, view }) => {
    renderer.removeAllViewProps();
    const colors = [RED, GREEN];
    const captures = colors.map((color) => {
      renderer.setBackground(color.map((value) => value / 255));
      const capture = view.captureNextImage();
      renderWindow.render();
      return capture;
    });
    const images = await Promise.all(
      captures.map(async (capture) =>
        testUtils.getImageDataFromURI(await capture)
      )
    );
    expect(images.map(centerPixel)).toEqual(colors);
  }
);

itOnEitherAPI(
  'a capture at another size leaves the view as it was',
  async ({ renderer, renderWindow, view }) => {
    const capture = (...args) => {
      const captured = view.captureNextImage('image/png', ...args);
      renderWindow.render();
      return captured;
    };
    const camera = renderer.getActiveCamera();
    camera.setViewAngle(50);
    camera.dolly(3);
    renderer.resetCameraClippingRange();
    const before = await capture();

    const canvas = view.getCanvas();
    const container = canvas.parentElement;
    const place = canvas.getBoundingClientRect().toJSON();
    const coveredPlaces = [];
    const subscription = view.onImageReady(() => {
      const cover = container.querySelector('img');
      if (cover) coveredPlaces.push(cover.getBoundingClientRect().toJSON());
    });
    const resized = await testUtils.getImageDataFromURI(
      await capture({ size: [60, 40], resetCamera: true })
    );
    subscription.unsubscribe();
    expect([resized.width, resized.height]).toEqual([60, 40]);
    expect(coveredPlaces).toEqual([place]);

    expect([...container.children]).toEqual([canvas]);
    expect(getComputedStyle(canvas).visibility).toBe('visible');
    expect(await capture()).toBe(before);
  }
);

itOnEitherAPI(
  'a function that resets the camera keeps its other changes',
  async ({ renderer, renderWindow, view }) => {
    const camera = renderer.getActiveCamera();
    const position = camera.getPosition();
    const captured = view.captureNextImage('image/png', {
      size: [60, 40],
      resetCamera: () => {
        camera.setPosition(0, 0, 9);
        camera.setViewAngle(12);
      },
    });
    renderWindow.render();
    await captured;
    expect(camera.getPosition()).toEqual(position);
    expect(camera.getViewAngle()).toBe(12);
  }
);

itOnEitherAPI(
  'a capture ends without an image when its view is deleted',
  async ({ view }) => {
    const captures = [
      view.captureNextImage(),
      view.captureNextImage('image/png', { scale: 2 }),
    ];
    view.delete();
    expect(await Promise.all(captures)).toEqual(['', '']);
  }
);

itOnEitherAPI(
  'a capture whose scaled size is not whole shows the scene',
  async ({ renderer, renderWindow, view }) => {
    renderer.removeAllViewProps();
    renderer.setBackground(1, 0, 0);
    view.setSize(121, 91);
    const capture = view.captureNextImage('image/png', { scale: 1.5 });
    renderWindow.render();
    const image = await testUtils.getImageDataFromURI(await capture);
    expect(Math.abs(image.width - 181.5)).toBe(0.5);
    expect(Math.abs(image.height - 136.5)).toBe(0.5);
    expect(pixelAt(image, 0, 0)).toEqual(RED);
    expect(pixelAt(image, image.width - 1, image.height - 1)).toEqual(RED);
  }
);

itOnEitherAPI(
  'a capture at another size skips the frames drawn before the resize',
  async ({ renderWindow, view }) => {
    const capture = view.captureNextImage('image/png', {
      size: [2 * SIZE, SIZE / 2],
    });
    renderWindow.render();
    renderWindow.render();
    const image = await testUtils.getImageDataFromURI(await capture);
    expect([image.width, image.height]).toEqual([2 * SIZE, SIZE / 2]);
    expect(view.getSize()).toEqual([SIZE, SIZE]);
  }
);

// The messages of the promise rejections that nobody handles in this test.
function trackUnhandledRejections() {
  const messages = [];
  const listener = ({ reason }) => messages.push(reason?.message ?? reason);
  window.addEventListener('unhandledrejection', listener);
  onTestFinished(() =>
    window.removeEventListener('unhandledrejection', listener)
  );
  return messages;
}

itOnEitherAPI(
  'a capture survives the release of the graphics resources',
  async ({ renderer, renderWindow, view }) => {
    const unhandled = trackUnhandledRejections();
    renderer.removeAllViewProps();
    renderer.setBackground(1, 0, 0);
    const capture = view.captureNextImage();
    renderWindow.render();
    view.releaseGraphicsResources();
    renderWindow.render();
    const image = await testUtils.getImageDataFromURI(await capture);
    expect(centerPixel(image)).toEqual(RED);
    expect(unhandled).toEqual([]);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a capture ends when its view is deleted before the image is read',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const unhandled = trackUnhandledRejections();
      const deleted = await createScene(gc);
      const other = await createScene(gc);
      const capture = deleted.view.captureNextImage();
      deleted.renderWindow.render();
      deleted.view.delete();
      expect(await capture).toBe('');
      // The image of the other view arrives after the readback was cut short.
      other.renderWindow.render();
      await other.view.getPixelsAsync();
      expect(unhandled).toEqual([]);
    } finally {
      gc.releaseResources();
    }
  }
);

const getImageSize = async (url) => {
  const { width, height } = await testUtils.getImageDataFromURI(url);
  return [width, height];
};

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'a listener that comes after a capture gets the image of its size first',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderWindow, view } = await createScene(
        gc,
        vtkOpenGLRenderWindow.newInstance
      );
      const listeners = [[], []];
      view.onImageReady((url) => listeners[0].push(url));
      const capture = view.captureNextImage('image/png', { size: [60, 40] });
      view.onImageReady((url) => listeners[1].push(url));
      renderWindow.render();
      await capture;
      const sizes = await Promise.all(
        listeners.map((urls) => Promise.all(urls.map(getImageSize)))
      );
      expect(sizes).toEqual([
        [
          [SIZE, SIZE],
          [60, 40],
        ],
        [
          [60, 40],
          [SIZE, SIZE],
        ],
      ]);
    } finally {
      gc.releaseResources();
    }
  }
);

itOnEitherAPI(
  'a view says that it wants a frame while a capture waits',
  async ({ renderWindow, view }) => {
    expect(view.getNotifyStartCaptureImage()).toBe(false);
    const capture = view.captureNextImage('image/png', { size: [60, 40] });
    expect(view.getNotifyStartCaptureImage()).toBe(true);
    renderWindow.render();
    await capture;
    expect(view.getNotifyStartCaptureImage()).toBe(false);
  }
);

// A view class of an application whose invokeImageReady() marks the images.
const newMarkingView = macro.newInstance((publicAPI, model, initialValues) => {
  vtkView.extend(publicAPI, model, initialValues);
  const superInvokeImageReady = publicAPI.invokeImageReady;
  publicAPI.invokeImageReady = (url) => superInvokeImageReady(`${url}#marked`);
});

itOnEitherAPI(
  'a capture takes the image that an own invokeImageReady() passes on',
  async ({ renderWindow, view }) => {
    const capture = view.captureNextImage('image/png', { size: [60, 40] });
    renderWindow.render();
    const [url, mark] = (await capture).split('#');
    expect(mark).toBe('marked');
    expect(await getImageSize(url)).toEqual([60, 40]);
  },
  newMarkingView
);

// A view class of an application that draws and reads its frames itself.
const newOwnFrameView = macro.newInstance((publicAPI, model, initialValues) => {
  vtkView.extend(publicAPI, model, initialValues);
  publicAPI.traverseAllPasses = () => {
    model.renderPasses.forEach((pass) => pass.traverse(publicAPI, null));
    if (__VTK_TEST_WEBGPU__) {
      model.device.submitCommandEncoder(model.commandEncoder);
      model.commandEncoder = null;
    }
    if (model.notifyStartCaptureImage) {
      publicAPI.invokeImageReady(model.canvas.toDataURL());
    }
  };
});

itOnEitherAPI(
  'captures end for a view class with an own traverseAllPasses()',
  async ({ renderWindow, view }) => {
    const capture = view.captureNextImage();
    renderWindow.render();
    expect(await getImageSize(await capture)).toEqual([SIZE, SIZE]);

    const resized = view.captureNextImage('image/png', { size: [60, 40] });
    renderWindow.render();
    expect(await getImageSize(await resized)).toEqual([60, 40]);
    expect(view.getSize()).toEqual([SIZE, SIZE]);
  },
  newOwnFrameView
);
