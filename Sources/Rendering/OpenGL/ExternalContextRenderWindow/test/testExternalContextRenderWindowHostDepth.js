import { expect, it, vi } from 'vitest';
import testUtils, {
  countChangedPixels,
} from 'vtk.js/Sources/Testing/testUtils';
import {
  createConeActor,
  createVolume,
} from 'vtk.js/Sources/Testing/renderTestUtils';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkCubeSource from 'vtk.js/Sources/Filters/Sources/CubeSource';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import {
  addCallbackActor,
  attachExternalWindow,
  createHostContext,
  createHostFramebuffer,
  deleteHostFramebuffer,
  readHost,
} from './helpers';

const PROPS = {
  'an opaque actor': (gc) => createConeActor(gc),
  'a translucent actor': (gc) => createConeActor(gc, { opacity: 0.5 }),
  'a volume': createVolume,
};

const DEPTH_FORMATS = [
  ['DEPTH_COMPONENT16', 'DEPTH_ATTACHMENT'],
  ['DEPTH_COMPONENT24', 'DEPTH_ATTACHMENT'],
  ['DEPTH_COMPONENT32F', 'DEPTH_ATTACHMENT'],
  ['DEPTH24_STENCIL8', 'DEPTH_STENCIL_ATTACHMENT'],
  ['DEPTH32F_STENCIL8', 'DEPTH_STENCIL_ATTACHMENT'],
];

// A host with a scene of one prop, drawn over the picture of the host
function createScene(gc, createProp) {
  const host = createHostContext(gc);
  const externalWindow = attachExternalWindow(gc, host);
  // A volume mapper asks the interactor for the frame rate to reach
  const interactor = gc.registerResource(
    vtkRenderWindowInteractor.newInstance()
  );
  interactor.setView(externalWindow);
  host.renderWindow.setInteractor(interactor);
  const prop = createProp(gc);
  host.renderer.addViewProp(prop);
  host.renderer.resetCamera();
  return { ...host, externalWindow, prop };
}

// A frame of a host with a wall in front of the left half of the scene
function paintWall(gl, externalWindow, framebuffer, wallDepth) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.disable(gl.SCISSOR_TEST);
  gl.colorMask(true, true, true, true);
  gl.depthMask(true);
  gl.clearColor(0.5, 0.5, 0.5, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.clearDepth(1);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(0, 0, 200, 400);
  gl.clearDepth(wallDepth);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  externalWindow.renderExternal({ framebuffer });
  return readHost(gl);
}

function cropHalf(picture, side) {
  const { data, width, height } = picture;
  const half = new ImageData(width / 2, height);
  const from = side === 'left' ? 0 : width / 2;
  for (let y = 0; y < height; y++) {
    const start = (y * width + from) * 4;
    half.data.set(data.subarray(start, start + width * 2), y * width * 2);
  }
  return half;
}

function expectWallHidesProp({ gl, externalWindow, prop }, framebuffer = null) {
  prop.setVisibility(false);
  const empty = paintWall(gl, externalWindow, framebuffer, 1);
  prop.setVisibility(true);
  const open = paintWall(gl, externalWindow, framebuffer, 1);
  const walled = paintWall(gl, externalWindow, framebuffer, 0);
  const compare = (picture, side) =>
    countChangedPixels(cropHalf(walled, side), cropHalf(picture, side));

  expect(compare(open, 'left')).toBeGreaterThan(1000);
  expect(compare(empty, 'left')).toBe(0);
  expect(compare(empty, 'right')).toBeGreaterThan(1000);
  expect(compare(open, 'right')).toBe(0);
  expect(gl.getError()).toBe(gl.NO_ERROR);
}

it.skipIf(__VTK_TEST_NO_WEBGL__).each(Object.keys(PROPS))(
  'Test the depth of a host canvas hides %s',
  (name) => {
    const gc = testUtils.createGarbageCollector();
    expectWallHidesProp(createScene(gc, PROPS[name]));
    gc.releaseResources();
  }
);

// Firefox can store 16 bits of depth as 24, which do not fit into its textures
// with 16 bits
function canCopyDepth(gl, format, attachment, framebuffer) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl[format], 400, 400);
  const copy = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, copy);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl[attachment],
    gl.TEXTURE_2D,
    texture,
    0
  );
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
  const area = [0, 0, 400, 400];
  gl.blitFramebuffer(...area, ...area, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
  const isCopied = gl.getError() === gl.NO_ERROR;
  gl.deleteFramebuffer(copy);
  gl.deleteTexture(texture);
  return isCopied;
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test the depth of a host framebuffer hides a translucent actor in each format',
  () => {
    const gc = testUtils.createGarbageCollector();
    const scene = createScene(gc, PROPS['a translucent actor']);
    const { gl } = scene;
    const target = createHostFramebuffer(gl, 400, 400);
    const copiedFormats = DEPTH_FORMATS.filter(([format, attachment]) => {
      const depth = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl[format], 400, 400);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      gl.framebufferRenderbuffer(
        gl.FRAMEBUFFER,
        gl[attachment],
        gl.RENDERBUFFER,
        depth
      );
      const isCopied = canCopyDepth(gl, format, attachment, target.framebuffer);
      if (isCopied) {
        expectWallHidesProp(scene, target.framebuffer);
      }
      gl.deleteRenderbuffer(depth);
      return isCopied;
    });
    expect(copiedFormats.flat()).toContain('DEPTH24_STENCIL8');
    deleteHostFramebuffer(gl, target);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each(['a translucent actor', 'a volume'])(
  'Test the depth of a host hides %s after a selection inside the frame',
  (name) => {
    const gc = testUtils.createGarbageCollector();
    const scene = createScene(gc, PROPS[name]);
    const { externalWindow, renderer } = scene;
    const selector = externalWindow.getSelector();
    selector.attach(externalWindow, renderer);
    selector.setArea(200, 200, 200, 200);
    let selections = 0;
    let selecting = false;
    addCallbackActor(gc, renderer, () => {
      if (!selecting) {
        selecting = true;
        selector.select();
        selecting = false;
        selections++;
      }
    });
    expectWallHidesProp(scene);
    expect(selections).toBeGreaterThan(0);
    gc.releaseResources();
  }
);

// The first layer stands in for a host that draws with the camera of the scene
it.skipIf(__VTK_TEST_NO_WEBGL__).each(Object.keys(PROPS))(
  'Test kept depth cuts %s where an actor of the same renderer does',
  (name) => {
    const drawScene = (layers) => {
      const gc = testUtils.createGarbageCollector();
      const { gl, externalWindow, renderer, renderWindow, prop } = createScene(
        gc,
        PROPS[name]
      );
      const bounds = prop.getBounds();
      const size = bounds[1] - bounds[0];

      const cube = gc.registerResource(
        vtkCubeSource.newInstance({
          center: prop.getCenter(),
          xLength: size / 2,
          yLength: size / 2,
          zLength: size / 4,
          rotations: [30, 40, 0],
        })
      );
      const mapper = gc.registerResource(vtkMapper.newInstance());
      mapper.setInputConnection(cube.getOutputPort());
      const actor = gc.registerResource(vtkActor.newInstance());
      actor.setMapper(mapper);

      if (layers === 2) {
        const back = gc.registerResource(vtkRenderer.newInstance());
        back.addActor(actor);
        back.setActiveCamera(renderer.getActiveCamera());
        renderWindow.addRenderer(back);
        renderWindow.setNumberOfLayers(2);
        renderer.setLayer(1);
      } else {
        renderer.addActor(actor);
      }
      const picture = paintWall(gl, externalWindow, null, 1);
      gc.releaseResources();
      return picture;
    };

    // The edges differ, because the copied depth is not antialiased
    expect(countChangedPixels(drawScene(2), drawScene(1))).toBeLessThan(200);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test only the first frame asks for the depth format of the host',
  () => {
    const gc = testUtils.createGarbageCollector();
    const scene = createScene(gc, PROPS['a translucent actor']);
    const { gl, externalWindow } = scene;
    externalWindow.renderExternal({ framebuffer: null });

    // These wait for the GPU
    const queries = ['getError', 'getFramebufferAttachmentParameter'].map(
      (name) => vi.spyOn(gl, name)
    );
    externalWindow.renderExternal({ framebuffer: null });
    queries.forEach((query) => {
      expect(query).not.toHaveBeenCalled();
      query.mockRestore();
    });
    gc.releaseResources();
  }
);
