// What a reset of the camera changes
const CAMERA_FIELDS = [
  'focalPoint',
  'position',
  'viewUp',
  'parallelScale',
  'viewAngle',
  'clippingRange',
  'physicalScale',
  'physicalTranslation',
];

// Shows an image in place of the canvas. Returns a function that shows the
// canvas again.
function coverCanvas({ canvas, el }, imageURL) {
  const image = document.createElement('img');
  Object.assign(image.style, {
    position: 'absolute',
    left: `${canvas.offsetLeft}px`,
    top: `${canvas.offsetTop}px`,
    width: `${canvas.offsetWidth}px`,
    height: `${canvas.offsetHeight}px`,
  });
  image.src = imageURL;
  el?.appendChild(image);

  // The canvas keeps its place on the page, where the canvases of props are
  // drawn into the image.
  const { visibility } = canvas.style;
  canvas.style.visibility = 'hidden';

  return () => {
    canvas.style.visibility = visibility;
    image.remove();
  };
}

// Returns a function that puts the cameras of the renderers back.
function saveCameras(renderers) {
  const cameras = renderers.map((renderer) => {
    const camera = renderer.getActiveCamera();
    return { camera, state: structuredClone(camera.get(...CAMERA_FIELDS)) };
  });
  return () => cameras.forEach(({ camera, state }) => camera.set(state));
}

/**
 * The captures of a view that wait for an image.
 *
 * A capture with a size of its own takes two frames. The image of the first one
 * covers the canvas while the view draws the second one at that size. The view
 * has the size of one capture at a time, and the other captures wait until it
 * has its own size again.
 *
 * resizeView(size) has to give the view that size.
 */
export default function createCaptures(publicAPI, model, resizeView) {
  const waiting = new Set();
  // The capture whose size the view has
  let current = null;
  let drawnFrames = 0;

  function resize(size) {
    resizeView(size);
    // No capture takes a frame that was drawn at the size before.
    waiting.forEach((capture) => {
      capture.requestFrame = drawnFrames;
    });
  }

  function start(capture, imageURL) {
    current = capture;
    capture.uncoverCanvas = coverCanvas(model, imageURL);
    capture.viewSize = model.size;
    resize(capture.size);

    const { resetCamera } = capture;
    if (resetCamera) {
      const renderers = model.renderable.getRenderers();
      // Renderers can share a camera, so save all before the first reset.
      capture.restoreCameras = saveCameras(renderers);
      renderers.forEach((renderer) =>
        resetCamera === true
          ? renderer.resetCamera()
          : resetCamera({ renderer })
      );
    }
    publicAPI.traverseAllPasses();
  }

  function finish({ viewSize, restoreCameras, uncoverCanvas }) {
    current = null;
    resize(viewSize);
    restoreCameras?.();
    uncoverCanvas();
    publicAPI.traverseAllPasses();
  }

  function deliver(getImageURL, frame) {
    const settle = (capture) => {
      waiting.delete(capture);
      capture.resolve(getImageURL(capture.format));
    };
    const ready = [...waiting].filter(
      ({ requestFrame }) => frame > requestFrame
    );
    if (current === null) {
      ready.filter(({ size }) => !size).forEach(settle);
      const next = ready.find(({ size }) => size);
      if (next) {
        start(next, getImageURL(next.format));
      }
    } else if (ready.includes(current)) {
      const done = current;
      settle(done);
      finish(done);
    }
  }

  const { invokeImageReady } = publicAPI;

  // The listeners come first, because a capture can draw more frames.
  function publish(getImageURL, frame) {
    invokeImageReady(getImageURL(model.imageFormat));
    deliver(getImageURL, frame);
  }

  publicAPI.invokeImageReady = (imageURL) => publish(() => imageURL, Infinity);

  return {
    // The size of the view when no capture has it resized
    getViewSize: () => current?.viewSize ?? model.size,

    // A promise of the image of a later frame. A size of null is the size of
    // the view.
    request({ format, size, resetCamera }) {
      model.imageFormat = format;
      return new Promise((resolve) => {
        waiting.add({
          format,
          size,
          resetCamera,
          resolve,
          requestFrame: drawnFrames,
        });
      });
    },

    // Counts a frame. When its image is wanted, returns a function that takes
    // a canvas with the image.
    frameDrawn() {
      drawnFrames += 1;
      if (!model.notifyStartCaptureImage && waiting.size === 0) {
        return null;
      }
      const frame = drawnFrames;
      return (canvas) => {
        const urls = {};
        publish((format) => {
          urls[format] ??= canvas.toDataURL(format);
          return urls[format];
        }, frame);
      };
    },

    // The view draws no more frames, so the captures get no image.
    cancel() {
      waiting.forEach(({ resolve, uncoverCanvas }) => {
        uncoverCanvas?.();
        resolve('');
      });
      waiting.clear();
    },
  };
}
