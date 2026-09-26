import { it, expect } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import {
  createTrackedRenderView,
  expectSameImageAfterRelease,
} from 'vtk.js/Sources/Testing/renderTestUtils';

import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkOpenGLImageResliceMapper from 'vtk.js/Sources/Rendering/OpenGL/ImageResliceMapper';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';
import { registerOverride } from 'vtk.js/Sources/Rendering/OpenGL/ViewNodeFactory';

const sideLen = 32;

// A reslice mapper whose OpenGL view node shows the handles of its default
// lookup textures
const newInspectableImageResliceMapper = macro.newInstance(
  (publicAPI, model, initialValues) => {
    vtkImageResliceMapper.extend(publicAPI, model, initialValues);
    model.classHierarchy.push('vtkInspectableImageResliceMapper');
  }
);
registerOverride(
  'vtkInspectableImageResliceMapper',
  macro.newInstance((publicAPI, model, initialValues) => {
    vtkOpenGLImageResliceMapper.extend(publicAPI, model, initialValues);
    publicAPI.getDefaultTextureHandles = () => ({
      color: model._defaultColorTexture?.oglObject.getHandle(),
      opacity: model._defaultPwfTexture?.oglObject.getHandle(),
    });
  })
);

// The property has no transfer functions, so the mapper draws with its default
// grayscale ramp and fully opaque lookup textures.
function renderResliceSlice(gc) {
  const tracked = createTrackedRenderView(gc);

  const imageData = vtkImageData.newInstance();
  imageData.setDimensions(sideLen, sideLen, sideLen);
  imageData.getPointData().setScalars(
    vtkDataArray.newInstance({
      name: 'scalars',
      values: Uint16Array.from({ length: sideLen ** 3 }, (_, i) => i % 4096),
    })
  );

  const slicePlane = gc.registerResource(vtkPlane.newInstance());
  slicePlane.setNormal(0, 0, 1);
  const mapper = gc.registerResource(newInspectableImageResliceMapper());
  mapper.setInputData(imageData);
  mapper.setSlicePlane(slicePlane);
  const actor = gc.registerResource(vtkImageSlice.newInstance());
  actor.setMapper(mapper);

  tracked.renderer.addActor(actor);
  tracked.renderer.resetCamera();
  tracked.renderWindow.render();
  return { ...tracked, actor, mapper, slicePlane };
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'reuses its default lookup textures across slice plane and property changes',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { tracker, renderWindow, view, actor, mapper, slicePlane } =
      renderResliceSlice(gc);
    const objectsAfterFirstRender = tracker.count();
    const node = view.getViewNodeFor(mapper);
    const handles = node.getDefaultTextureHandles();
    expect(handles.color).toBeTruthy();
    expect(handles.opacity).toBeTruthy();

    for (let z = 1; z < sideLen / 2; ++z) {
      slicePlane.setOrigin(0, 0, z);
      renderWindow.render();
      expect(node.getDefaultTextureHandles()).toEqual(handles);
    }
    actor.getProperty().setColorWindow(1000);
    actor.getProperty().setColorLevel(500);
    renderWindow.render();
    expect(tracker.count()).toBe(objectsAfterFirstRender);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'replaces a default lookup texture when its width changes, freeing the old one',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { tracker, renderWindow, view, mapper } = renderResliceSlice(gc);
    const objectsAfterFirstRender = tracker.count();
    const node = view.getViewNodeFor(mapper);
    const first = node.getDefaultTextureHandles();

    mapper.setColorTextureWidth(512);
    renderWindow.render();
    const afterColor = node.getDefaultTextureHandles();
    expect(afterColor.color).toBeTruthy();
    expect(afterColor.color).not.toBe(first.color);
    expect(afterColor.opacity).toBe(first.opacity);
    expect(tracker.count()).toBe(objectsAfterFirstRender);

    mapper.setOpacityTextureWidth(512);
    renderWindow.render();
    const afterOpacity = node.getDefaultTextureHandles();
    expect(afterOpacity.opacity).toBeTruthy();
    expect(afterOpacity.opacity).not.toBe(first.opacity);
    expect(afterOpacity.color).toBe(afterColor.color);
    expect(tracker.count()).toBe(objectsAfterFirstRender);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'frees its default lookup textures when the slice leaves the scene',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { tracker, renderer, renderWindow, actor, emptySceneObjects } =
      renderResliceSlice(gc);
    expect(tracker.count()).toBeGreaterThan(emptySceneObjects);

    renderer.removeActor(actor);
    renderWindow.render();
    expect(tracker.count()).toBe(emptySceneObjects);

    gc.releaseResources();
  }
);

// An oblique slice whose lookup textures are shared through its transfer
// functions, or one that draws label outlines from textures of its own
function createObliqueActor(gc, { labelOutline = false } = {}) {
  const center = [8, 8, 8];
  const slicePlane = gc.registerResource(
    vtkPlane.newInstance({ normal: [1, 1, 1], origin: center })
  );
  const mapper = gc.registerResource(vtkImageResliceMapper.newInstance());
  mapper.setInputData(testUtils.createImage([16, 16, 16], [1, 1, 1]));
  mapper.setSlicePlane(slicePlane);
  const actor = gc.registerResource(vtkImageSlice.newInstance());
  actor.setMapper(mapper);

  const color = gc.registerResource(vtkColorTransferFunction.newInstance());
  color.addRGBPoint(0, 0, 0, 1);
  color.addRGBPoint(255, 1, 0.5, 0);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(0, 0.5);
  opacity.addPoint(255, 1);
  actor.getProperty().setRGBTransferFunction(color);
  actor.getProperty().setPiecewiseFunction(opacity);
  actor.getProperty().setUseLabelOutline(labelOutline);
  return actor;
}

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  ['a slice', false],
  ['label outlines', true],
])('draws %s again after its resources are released', (_, labelOutline) =>
  expectSameImageAfterRelease((gc) => createObliqueActor(gc, { labelOutline }))
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'holds its shared textures again after a release',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { tracker, renderer, renderWindow, view } =
      createTrackedRenderView(gc);
    const actor = createObliqueActor(gc);
    renderer.addActor(actor);
    renderer.resetCamera();
    renderWindow.render();
    const objectsAlone = tracker.count();

    const other = createObliqueActor(gc);
    other.getMapper().setInputData(actor.getMapper().getInputData());
    other.setProperty(actor.getProperty());
    renderer.addActor(other);
    renderWindow.render();
    view.getViewNodeFor(actor.getMapper()).releaseGraphicsResources();
    renderWindow.render();

    // A hidden slice cannot rebuild a texture that the other one frees
    actor.setVisibility(false);
    renderer.removeActor(other);
    renderWindow.render();
    expect(tracker.count()).toBe(objectsAlone);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'frees the label outline textures it replaces and the ones it draws with',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { tracker, renderer, renderWindow, emptySceneObjects } =
      createTrackedRenderView(gc);
    const actor = createObliqueActor(gc, { labelOutline: true });
    renderer.addActor(actor);
    renderer.resetCamera();
    renderWindow.render();
    const objectsInUse = tracker.count();

    actor.getProperty().setLabelOutlineThickness([2]);
    renderWindow.render();
    expect(tracker.count()).toBe(objectsInUse);

    actor.getProperty().setLabelOutlineOpacity([0.5]);
    renderWindow.render();
    expect(tracker.count()).toBe(objectsInUse);

    renderer.removeActor(actor);
    renderWindow.render();
    expect(tracker.count()).toBe(emptySceneObjects);

    gc.releaseResources();
  }
);
