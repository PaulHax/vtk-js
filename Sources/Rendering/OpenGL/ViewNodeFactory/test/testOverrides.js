import { expect, it } from 'vitest';

import {
  createConeActor,
  createTrackedRenderView,
  readCenterPixel,
} from 'vtk.js/Sources/Testing/renderTestUtils';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import macro from 'vtk.js/Sources/macros';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkOpenGLPolyDataMapper from 'vtk.js/Sources/Rendering/OpenGL/PolyDataMapper';
import vtkOpenGLViewNodeFactory from 'vtk.js/Sources/Rendering/OpenGL/ViewNodeFactory';

const WHITE = [255, 255, 255, 255];
const BLACK = [0, 0, 0, 255];

// A mapper class that no profile knows
const newOwnMapper = macro.newInstance((publicAPI, model, values) => {
  vtkMapper.extend(publicAPI, model, values);
  model.classHierarchy.push('vtkTestOwnMapper');
});

// A node that draws nothing
const newHidingNode = macro.newInstance((publicAPI, model, values) => {
  vtkOpenGLPolyDataMapper.extend(publicAPI, model, values);
  publicAPI.render = () => {};
});

// The color in the center of a view that draws a cone with the factory
function drawCone(gc, factory, newMapper = vtkMapper.newInstance) {
  const { renderer, renderWindow, view } = createTrackedRenderView(gc);
  if (factory) {
    // The view has rendered already, so the renderer gets a node of the factory
    renderWindow.removeRenderer(renderer);
    renderWindow.render();
    view.setMyFactory(factory);
    renderWindow.addRenderer(renderer);
  }
  const actor = createConeActor(gc);
  const mapper = gc.registerResource(newMapper());
  mapper.setInputData(actor.getMapper().getInputData());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  renderer.setBackground(0, 0, 0);
  renderer.addActor(actor);
  renderer.resetCamera();
  renderWindow.render();
  return Array.from(readCenterPixel(view));
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'draws with a factory that copies the shared overrides',
  () => {
    const gc = testUtils.createGarbageCollector();
    const newCopyingFactory = macro.newInstance((publicAPI, model, values) => {
      vtkOpenGLViewNodeFactory.extend(publicAPI, model, values);
      model.overrides = {
        ...model.overrides,
        vtkTestOwnMapper: vtkOpenGLPolyDataMapper.newInstance,
      };
    });
    expect(drawCone(gc, newCopyingFactory(), newOwnMapper)).toEqual(WHITE);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'uses an override in all views that is written into those of one factory',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { overrides } = vtkOpenGLViewNodeFactory
      .newInstance()
      .get('overrides');
    overrides.vtkTestOwnMapper = vtkOpenGLPolyDataMapper.newInstance;
    try {
      expect(drawCone(gc, null, newOwnMapper)).toEqual(WHITE);
    } finally {
      delete overrides.vtkTestOwnMapper;
      gc.releaseResources();
    }
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'keeps the overrides of one factory from the other views',
  () => {
    const gc = testUtils.createGarbageCollector();
    const factory = vtkOpenGLViewNodeFactory.newInstance();
    factory.registerOverride('vtkMapper', newHidingNode);
    expect(drawCone(gc, factory)).toEqual(BLACK);
    expect(drawCone(gc)).toEqual(WHITE);
    gc.releaseResources();
  }
);
