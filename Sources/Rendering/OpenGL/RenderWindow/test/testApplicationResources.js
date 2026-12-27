import { describe, expect, it, onTestFinished } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import {
  createTrackedRenderView,
  readCenterPixel,
} from 'vtk.js/Sources/Testing/renderTestUtils';
import * as macro from 'vtk.js/Sources/macros';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkImageMapper from 'vtk.js/Sources/Rendering/Core/ImageMapper';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkBufferObject from 'vtk.js/Sources/Rendering/OpenGL/BufferObject';
import vtkCellArrayBufferObject from 'vtk.js/Sources/Rendering/OpenGL/CellArrayBufferObject';
import vtkHelper from 'vtk.js/Sources/Rendering/OpenGL/Helper';
import vtkOpenGLImageMapper from 'vtk.js/Sources/Rendering/OpenGL/ImageMapper';
import vtkOpenGLImageResliceMapper from 'vtk.js/Sources/Rendering/OpenGL/ImageResliceMapper';
import vtkOpenGLPolyDataMapper from 'vtk.js/Sources/Rendering/OpenGL/PolyDataMapper';
import { registerOverride } from 'vtk.js/Sources/Rendering/OpenGL/ViewNodeFactory';

// What an application does with the nodes and GPU resources of a WebGL view.

const SIZE = 8;

const createScalars = () =>
  vtkDataArray.newInstance({ values: new Uint8Array(SIZE ** 3).fill(200) });

const createResliceMapper = () =>
  vtkImageResliceMapper.newInstance({
    slicePlane: vtkPlane.newInstance({ normal: [0, 0, 1], origin: [4, 4, 4] }),
  });

function createScene() {
  const gc = testUtils.createGarbageCollector();
  onTestFinished(() => gc.releaseResources());
  const scene = createTrackedRenderView(gc);
  scene.renderer.setBackground(0, 0, 0);
  return { gc, ...scene };
}

function addSlice({ gc, renderer }, mapper, scalars) {
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(SIZE, SIZE, SIZE);
  if (scalars) image.getPointData().setScalars(scalars);
  gc.registerResource(mapper).setInputData(image);
  const actor = gc.registerResource(vtkImageSlice.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setColorWindow(255);
  actor.getProperty().setColorLevel(127.5);
  renderer.addActor(actor);
  renderer.resetCamera();
  return actor;
}

function addSphere({ gc, renderer }, resolution = 32) {
  const source = gc.registerResource(
    vtkSphereSource.newInstance({
      thetaResolution: resolution,
      phiResolution: resolution,
    })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.getProperty().setColor(1, 0, 0);
  renderer.addActor(actor);
  renderer.resetCamera();
  return { actor, mapper };
}

function useOwnClass(className, parent, addMethods) {
  registerOverride(
    className,
    macro.newInstance((publicAPI, model, initialValues) => {
      parent.extend(publicAPI, model, initialValues);
      addMethods(publicAPI, model);
    })
  );
  onTestFinished(() => registerOverride(className, parent.newInstance));
}

describe.skipIf(__VTK_TEST_NO_WEBGL__)('resources of an application', () => {
  it('a subclass that draws another input builds its buffers once', () => {
    const coarse = vtkSphereSource
      .newInstance({ thetaResolution: 8, phiResolution: 8 })
      .getOutputData();
    let builds = 0;
    useOwnClass('vtkMapper', vtkOpenGLPolyDataMapper, (publicAPI, model) => {
      const { buildBufferObjects, renderPieceStart } = publicAPI;
      publicAPI.renderPieceStart = (...args) => {
        model.currentInput = coarse;
        renderPieceStart(...args);
      };
      publicAPI.buildBufferObjects = (...args) => {
        builds += 1;
        buildBufferObjects(...args);
      };
    });
    const scene = createScene();
    addSphere(scene);
    scene.renderWindow.render();
    scene.renderWindow.render();
    scene.renderWindow.render();
    expect(builds).toBe(1);
  });

  it('a subclass can supply the scalars of an image while it builds', () => {
    useOwnClass(
      'vtkAbstractImageMapper',
      vtkOpenGLImageMapper,
      (publicAPI, model) => {
        const { buildBufferObjects } = publicAPI;
        publicAPI.buildBufferObjects = (...args) => {
          const pointData = model.currentInput.getPointData();
          if (!pointData.getScalars()) pointData.setScalars(createScalars());
          buildBufferObjects(...args);
        };
      }
    );
    const scene = createScene();
    addSlice(scene, vtkImageMapper.newInstance({ slice: 4 }));
    scene.renderWindow.render();
    expect(readCenterPixel(scene.view)[0]).toBe(200);
  });

  it('a subclass with a release method of its own leaks no texture', () => {
    useOwnClass(
      'vtkImageResliceMapper',
      vtkOpenGLImageResliceMapper,
      (publicAPI) => {
        publicAPI.releaseGraphicsResources = () => {};
      }
    );
    const scene = createScene();
    const scalars = createScalars();
    const actor = addSlice(scene, createResliceMapper(), scalars);
    const getResource = () => scene.view.getGraphicsResourceForObject(scalars);
    scene.renderWindow.render();
    expect(getResource().oglObject.getHandle()).toBeTruthy();
    scene.renderer.removeActor(actor);
    scene.renderWindow.render();
    expect(getResource()).toBe(undefined);
  });

  it('a color buffer of the application survives a mesh without colors', () => {
    const scene = createScene();
    const { mapper } = addSphere(scene);
    scene.renderWindow.render();
    const colors = vtkBufferObject.newInstance();
    colors.setOpenGLRenderWindow(scene.view);
    colors.upload(new Uint8Array(16).fill(255), 0);
    const size = colors.getAllocatedGPUMemoryInBytes();
    const cellBuffer = vtkCellArrayBufferObject.newInstance();
    cellBuffer.setOpenGLRenderWindow(scene.view);
    cellBuffer.setColorBO(colors);
    const input = mapper.getInputData();
    cellBuffer.createVBO(input.getPolys(), 'polys', 2, {
      points: input.getPoints(),
      cellOffset: 0,
    });
    expect(cellBuffer.getColorBO()).toBe(null);
    expect(colors.getAllocatedGPUMemoryInBytes()).toBe(size);
  });

  it('released resources are gone for the application', () => {
    const scene = createScene();
    const scalars = createScalars();
    addSlice(scene, createResliceMapper(), scalars);
    const getResource = () => scene.view.getGraphicsResourceForObject(scalars);
    scene.renderWindow.render();
    expect(getResource().oglObject.getHandle()).toBeTruthy();
    scene.view.releaseGraphicsResources();
    expect(getResource()).toBe(undefined);
    scene.renderWindow.render();
    expect(readCenterPixel(scene.view)[0]).toBe(200);
  });

  it('restoreContext() on a living context keeps the nodes', () => {
    const scene = createScene();
    const { mapper } = addSphere(scene);
    scene.renderWindow.render();
    const node = scene.view.getViewNodeFor(mapper);
    scene.view.restoreContext();
    scene.renderWindow.render();
    expect(scene.view.getViewNodeFor(mapper)).toBe(node);
    expect(Array.from(readCenterPixel(scene.view))).toEqual([255, 0, 0, 255]);
  });

  it('a helper has no program after a failed build', () => {
    const helper = vtkHelper.newInstance();
    expect(helper.getProgram().getHandle()).toBe(0);
    helper.setProgram(null);
    expect(helper.getProgram()).toBe(null);
  });
});
