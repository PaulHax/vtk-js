// Only these come back after a resetCamera function of the application. Its other
// changes to the camera stay.
const RESTORED_AFTER_CALLBACK = ['focalPoint', 'position', 'parallelScale'];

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
function saveCameras(renderers, fields) {
  const cameras = renderers.map((renderer) => {
    const camera = renderer.getActiveCamera();
    return { camera, state: structuredClone(camera.get(...fields)) };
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
  // The frame whose image the listeners get
  let published = null;
  let notifiedBefore = false;

  function wait(capture) {
    if (waiting.size === 0) {
      // Tells the view, and an application that draws it, to deliver images
      notifiedBefore = model.notifyStartCaptureImage;
      model.notifyStartCaptureImage = true;
    }
    waiting.add(capture);
  }

  function settle(capture, imageURL) {
    waiting.delete(capture);
    capture.subscription.unsubscribe();
    if (waiting.size === 0) {
      model.notifyStartCaptureImage &&= notifiedBefore;
    }
    capture.resolve(imageURL);
  }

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
      capture.restoreCameras = saveCameras(
        renderers,
        resetCamera === true ? CAMERA_FIELDS : RESTORED_AFTER_CALLBACK
      );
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

  // A capture listens to the images like an application does, so it takes its
  // turn among the other listeners. An image that did not come from publish()
  // shows the current scene.
  function receive(capture, imageURL) {
    const { frame, getImageURL } =
      published?.imageURL === imageURL
        ? published
        : { frame: published?.frame ?? Infinity, getImageURL: () => imageURL };
    const take = (ready) => settle(ready, getImageURL(ready.format));
    const isReady = ({ requestFrame }) => frame > requestFrame;

    if (!waiting.has(capture) || !isReady(capture)) {
      return;
    }
    if (current === capture) {
      take(capture);
      finish(capture);
    } else if (current === null && !capture.size) {
      take(capture);
    } else if (current === null) {
      [...waiting]
        .filter((other) => !other.size && isReady(other))
        .forEach(take);
      start(capture, getImageURL(capture.format));
    }
  }

  function publish(getImageURL, frame) {
    // A capture can draw another frame before all listeners have this one.
    const outer = published;
    const imageURL = getImageURL(model.imageFormat);
    published = { imageURL, getImageURL, frame };
    try {
      publicAPI.invokeImageReady(imageURL);
    } finally {
      published = outer;
    }
  }

  return {
    // The size of the view when no capture has it resized
    getViewSize: () => current?.viewSize ?? model.size,

    // A promise of the image of a later frame. A size of null is the size of
    // the view.
    request({ format, size, resetCamera }) {
      model.imageFormat = format;
      return new Promise((resolve) => {
        const capture = {
          format,
          size,
          resetCamera,
          resolve,
          requestFrame: drawnFrames,
        };
        capture.subscription = publicAPI.onImageReady((imageURL) =>
          receive(capture, imageURL)
        );
        wait(capture);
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
      waiting.forEach((capture) => {
        capture.uncoverCanvas?.();
        settle(capture, '');
      });
    },
  };
}
