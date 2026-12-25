import { expect, it, vi } from 'vitest';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';
import { createConeActor } from 'vtk.js/Sources/Testing/renderTestUtils';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkCubeSource from 'vtk.js/Sources/Filters/Sources/CubeSource';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPixelSpaceCallbackMapper from 'vtk.js/Sources/Rendering/Core/PixelSpaceCallbackMapper';
import vtkPolyLineWidget from 'vtk.js/Sources/Widgets/Widgets3D/PolyLineWidget';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import vtkWidgetManager from 'vtk.js/Sources/Widgets/Core/WidgetManager';
import { FieldAssociations } from 'vtk.js/Sources/Common/DataModel/DataSet/Constants';
import createExternalContextWindow, {
  attachExternalWindow,
  createDirtyHostResources,
  createHostContext,
  createHostFramebuffer,
  deleteDirtyHostResources,
  deleteHostFramebuffer,
  dirtyHostGLState,
  paintHost,
  readHost,
} from './helpers';

const { FIELD_ASSOCIATION_CELLS, FIELD_ASSOCIATION_POINTS } = FieldAssociations;

async function selectAt(view, renderer, x, y) {
  const nodes = await view.getSelector().selectAsync(renderer, x, y, x, y);
  return nodes.map((node) => node.getProperties());
}

async function pickProps(view, renderer, x, y) {
  return (await selectAt(view, renderer, x, y)).map(({ prop }) => prop);
}

// The live objects of one type that a context has made since this call
function trackLive(gl, type) {
  const live = new Set();
  const create = gl[`create${type}`];
  const remove = gl[`delete${type}`];
  gl[`create${type}`] = () => {
    const object = create.call(gl);
    live.add(object);
    return object;
  };
  gl[`delete${type}`] = (object) => {
    live.delete(object);
    remove.call(gl, object);
  };
  return live;
}

// Calls back in the middle of every traversal, also in those of a selector
function addCallbackActor(gc, renderer, callback) {
  const mapper = gc.registerResource(vtkPixelSpaceCallbackMapper.newInstance());
  const source = gc.registerResource(vtkCubeSource.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  mapper.setCallback(callback);
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);
}

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  ['on the canvas', { hostFramebuffer: false, redirected: false }],
  ['on the canvas, redirected', { hostFramebuffer: false, redirected: true }],
  ['in a framebuffer', { hostFramebuffer: true, redirected: false }],
  ['in a framebuffer, redirected', { hostFramebuffer: true, redirected: true }],
])(
  'Test a selection between two frames of a host %s',
  async (name, { hostFramebuffer, redirected }) => {
    const gc = testUtils.createGarbageCollector();
    const { gl, externalWindow, renderer, renderWindow } =
      createExternalContextWindow(gc);
    externalWindow.setAutoClear(false);
    const [cone] = renderer.getActors();
    renderer.setViewport(0, 0, 0.5, 1);

    const rightRenderer = gc.registerResource(vtkRenderer.newInstance());
    rightRenderer.setViewport(0.5, 0, 1, 1);
    renderWindow.addRenderer(rightRenderer);
    const cube = gc.registerResource(vtkActor.newInstance());
    const mapper = gc.registerResource(vtkMapper.newInstance());
    const source = gc.registerResource(vtkCubeSource.newInstance());
    mapper.setInputConnection(source.getOutputPort());
    cube.setMapper(mapper);
    rightRenderer.addActor(cube);
    rightRenderer.resetCamera();

    const requestRender = vi.fn();
    externalWindow.setRenderCallback(redirected ? requestRender : null);
    const host = hostFramebuffer ? createHostFramebuffer(gl, 400, 400) : null;
    const framebuffer = host?.framebuffer ?? null;
    const picture = paintHost(gl, externalWindow, framebuffer);

    // The host leaves any state behind, on the framebuffer of its next frame
    const resources = createDirtyHostResources(gl);
    const pick = (...args) => {
      dirtyHostGLState(gl, resources);
      return pickProps(externalWindow, ...args);
    };
    expect(await pick(renderer, 100, 200)).toEqual([cone]);
    expect(await pick(rightRenderer, 300, 200)).toEqual([cube]);
    cone.setVisibility(false);
    expect(await pick(renderer, 100, 200)).toEqual([]);
    cone.setVisibility(true);

    expect(requestRender).not.toHaveBeenCalled();
    expect(gl.getParameter(gl.FRAMEBUFFER_BINDING)).toBe(framebuffer);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);
    expect(gl.getParameter(gl.VERTEX_ARRAY_BINDING)).toBe(null);
    expect(countDifferingPixels(readHost(gl), picture)).toBe(0);
    expect(
      countDifferingPixels(paintHost(gl, externalWindow, framebuffer), picture)
    ).toBe(0);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (host) deleteHostFramebuffer(gl, host);
    deleteDirtyHostResources(gl, resources);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test a selection inside a frame of the host',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { gl, externalWindow, renderer } = createExternalContextWindow(gc);
    const [cone] = renderer.getActors();
    const requestRender = vi.fn();
    externalWindow.setRenderCallback(requestRender);

    let picking = false;
    let nodes = null;
    const selector = externalWindow.getSelector();
    selector.attach(externalWindow, renderer);
    selector.setArea(200, 200, 200, 200);
    renderer.removeActor(cone);
    addCallbackActor(gc, renderer, () => {
      if (picking) {
        picking = false;
        nodes = selector.select();
      }
    });
    renderer.addActor(cone);

    const picture = paintHost(gl, externalWindow);
    picking = true;
    expect(countDifferingPixels(paintHost(gl, externalWindow), picture)).toBe(
      0
    );
    expect(nodes.map((node) => node.getProperties().prop)).toEqual([cone]);
    expect(requestRender).not.toHaveBeenCalled();

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each([[false], [true]])(
  'Test a selection survives render requests from its own passes, redirected %s',
  async (redirected) => {
    const gc = testUtils.createGarbageCollector();
    const { externalWindow, renderer, renderWindow } =
      createExternalContextWindow(gc);
    const [cone] = renderer.getActors();
    externalWindow.renderExternal();

    let requests = 0;
    addCallbackActor(gc, renderer, () => {
      requests += 1;
      renderWindow.render();
    });
    const requestRender = vi.fn();
    externalWindow.setRenderCallback(redirected ? requestRender : null);
    expect(await pickProps(externalWindow, renderer, 200, 200)).toEqual([cone]);
    expect(requests).toBeGreaterThan(0);
    expect(requestRender).not.toHaveBeenCalled();

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test a selection on a canvas that the host has resized',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { gl, externalWindow, renderer } = createExternalContextWindow(gc);
    externalWindow.renderExternal();

    gl.canvas.width = 200;
    gl.canvas.height = 200;
    expect(await pickProps(externalWindow, renderer, 100, 100)).toEqual(
      renderer.getActors()
    );
    expect(externalWindow.getSize()).toEqual([200, 200]);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each([[false], [true]])(
  'Test a selection of renderers that preserve their buffers, autoClear %s',
  async (autoClear) => {
    const gc = testUtils.createGarbageCollector();
    const { externalWindow, renderer } = createExternalContextWindow(gc);
    externalWindow.setAutoClear(autoClear);
    renderer.setPreserveColorBuffer(true);
    renderer.setPreserveDepthBuffer(true);
    renderer.getActiveCamera().setClippingRange(0.1, 10);
    externalWindow.renderExternal();
    externalWindow.getSelector().setCaptureZValues(true);

    // The cone behind its old place, where the last selection was in front
    const [cone] = renderer.getActors();
    const [before] = await selectAt(externalWindow, renderer, 200, 200);
    cone.setPosition(0, 0, -1);
    const [after] = await selectAt(externalWindow, renderer, 200, 200);
    expect(after.prop).toBe(cone);
    expect(after.worldPosition[2]).toBeCloseTo(before.worldPosition[2] - 1, 1);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  ['cells', FIELD_ASSOCIATION_CELLS],
  ['points', FIELD_ASSOCIATION_POINTS],
])(
  'Test a selection of %s asks for no state that waits for the GPU',
  async (name, fieldAssociation) => {
    const gc = testUtils.createGarbageCollector();
    const { gl, externalWindow, renderer } = createExternalContextWindow(gc);
    externalWindow.renderExternal();
    externalWindow.getSelector().setFieldAssociation(fieldAssociation);
    await selectAt(externalWindow, renderer, 200, 200);

    const getParameter = vi.spyOn(gl, 'getParameter');
    await selectAt(externalWindow, renderer, 200, 200);
    const queries = new Set(getParameter.mock.calls.map(([name]) => name));
    getParameter.mockRestore();
    expect([...queries]).toEqual([gl.FRAMEBUFFER_BINDING]);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test a deleted window leaves nothing on the context of the host',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const host = createHostContext(gc);
    const programs = trackLive(host.gl, 'Program');
    const framebuffers = trackLive(host.gl, 'Framebuffer');
    const tracker = testUtils.trackWebGLObjects();

    const externalWindow = attachExternalWindow(gc, host);
    const actor = createConeActor(gc, { opacity: 0.5 });
    host.renderer.addActor(actor);
    host.renderer.resetCamera();
    externalWindow.renderExternal();

    const pick = () => pickProps(externalWindow, host.renderer, 200, 200);
    expect(await pick()).toEqual([actor]);
    expect(framebuffers.size).toBeGreaterThan(0);
    externalWindow.releaseGraphicsResources();
    expect(framebuffers.size).toBe(0);

    expect(await pick()).toEqual([actor]);
    expect(programs.size).toBeGreaterThan(0);
    externalWindow.delete();
    expect(tracker.count()).toBe(0);
    expect(programs.size).toBe(0);
    expect(host.gl.getError()).toBe(host.gl.NO_ERROR);

    gc.releaseResources();
  }
);

// A handle of a widget, 40 CSS pixels wide
function addHandle(gc, { externalWindow, renderer, renderWindow }, origin) {
  const interactor = gc.registerResource(
    vtkRenderWindowInteractor.newInstance()
  );
  interactor.setView(externalWindow);
  interactor.initialize();
  renderWindow.setInteractor(interactor);
  const widgetManager = gc.registerResource(vtkWidgetManager.newInstance(), 1);
  widgetManager.setRenderer(renderer);
  const widget = gc.registerResource(vtkPolyLineWidget.newInstance());
  widgetManager.addWidget(widget);
  const handle = widget.getWidgetState().addHandle();
  handle.setOrigin(...origin);
  handle.setScale1(40);
  return { interactor, handle };
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test a widget manager on the canvas of a host',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const scene = createExternalContextWindow(gc);
    const { externalWindow, renderer } = scene;
    const requestRender = vi.fn();
    externalWindow.setRenderCallback(requestRender);
    externalWindow.renderExternal();

    const { interactor, handle } = addHandle(gc, scene, [0, 0.7, 0]);
    externalWindow.renderExternal();

    const [x, y] = externalWindow.worldToDisplay(0, 0.7, 0, renderer);
    const hover = async (...position) => {
      requestRender.mockClear();
      interactor.mouseMoveEvent({
        position: { x: position[0], y: position[1], z: 0 },
      });
      await new Promise((resolve) => {
        setTimeout(resolve);
      });
    };
    await hover(10, 10);
    expect(handle.getActive()).toBe(false);
    expect(requestRender).not.toHaveBeenCalled();
    await hover(x, y);
    expect(handle.getActive()).toBe(true);
    expect(requestRender).toHaveBeenCalledTimes(1);
    await hover(10, 10);
    expect(handle.getActive()).toBe(false);
    expect(requestRender).toHaveBeenCalledTimes(1);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test a handle keeps its CSS size on a host canvas whose density changes',
  () => {
    const gc = testUtils.createGarbageCollector();
    const scene = createExternalContextWindow(gc);
    const { gl, externalWindow, renderer } = scene;
    renderer.getActors()[0].setVisibility(false);
    const readRow = () => {
      const { data, width } = paintHost(gl, externalWindow);
      return new Uint32Array(data.buffer, 200 * width * 4, width);
    };
    const [background] = readRow();
    addHandle(gc, scene, [0, 0, 0]);

    // The canvas keeps its 400 device pixels, as with the zoom of a browser
    [
      [400, 40],
      [200, 80],
      [400, 40],
    ].forEach(([cssSize, handleWidth]) => {
      gl.canvas.style.width = `${cssSize}px`;
      gl.canvas.style.height = `${cssSize}px`;
      renderer.getActiveCamera().modified();
      const width = readRow().filter((pixel) => pixel !== background).length;
      expect(Math.abs(width - handleWidth)).toBeLessThanOrEqual(2);
    });
    gc.releaseResources();
  }
);
