import { describe, expect, it } from 'vitest';

import {
  createConeActor,
  createTrackedRenderView,
  readCenterPixel,
} from 'vtk.js/Sources/Testing/renderTestUtils';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import macro from 'vtk.js/Sources/macros';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPixelSpaceCallbackMapper from 'vtk.js/Sources/Rendering/Core/PixelSpaceCallbackMapper';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';
import vtkViewNode from 'vtk.js/Sources/Rendering/SceneGraph/ViewNode';
import { registerOverride } from 'vtk.js/Sources/Rendering/OpenGL/ViewNodeFactory';

describe('vtkOpenGLActor visibility traversal', () => {
  it.skipIf(__VTK_TEST_NO_WEBGL__)(
    'makes the view nodes of a hidden actor',
    () => {
      const gc = testUtils.createGarbageCollector();
      const { renderer, renderWindow, view } = createTrackedRenderView(gc);
      const actor = createConeActor(gc);
      actor.setVisibility(false);
      renderer.addActor(actor);
      renderWindow.render();
      expect(view.getViewNodeFor(actor.getMapper())).toBeTruthy();
      gc.releaseResources();
    }
  );

  // An element of the page that is there while its actor is visible
  it.skipIf(__VTK_TEST_NO_WEBGL__)(
    'tells the mapper node of an application that its actor is hidden',
    () => {
      const gc = testUtils.createGarbageCollector();
      const label = gc.registerDOMElement(document.createElement('div'));
      const newLabelMapper = macro.newInstance((publicAPI, model, values) => {
        vtkMapper.extend(publicAPI, model, values);
        model.classHierarchy.push('vtkTestLabelMapper');
      });
      const newLabelNode = macro.newInstance((publicAPI, model, values) => {
        vtkViewNode.extend(publicAPI, model, values);
        publicAPI.buildPass = (prepass) => {
          if (prepass) {
            const actorNode =
              publicAPI.getFirstAncestorOfType('vtkOpenGLActor');
            label.hidden = !actorNode.getRenderable().getVisibility();
          }
        };
      });
      registerOverride('vtkTestLabelMapper', newLabelNode);

      const { renderer, renderWindow } = createTrackedRenderView(gc);
      const actor = createConeActor(gc);
      actor.setMapper(gc.registerResource(newLabelMapper()));
      renderer.addActor(actor);
      renderWindow.render();
      expect(label.hidden).toBe(false);
      actor.setVisibility(false);
      renderWindow.render();
      expect(label.hidden).toBe(true);
      gc.releaseResources();
    }
  );

  it.skipIf(__VTK_TEST_NO_WEBGL__)(
    'draws an actor in the frame in which a callback shows it',
    () => {
      const gc = testUtils.createGarbageCollector();
      const { renderer, renderWindow, view } = createTrackedRenderView(gc);
      const actor = createConeActor(gc);
      actor.getProperty().setLighting(false);
      actor.setVisibility(false);
      const callbackMapper = gc.registerResource(
        vtkPixelSpaceCallbackMapper.newInstance()
      );
      callbackMapper.setInputData(
        createConeActor(gc).getMapper().getInputData()
      );
      callbackMapper.setCallback(() => actor.setVisibility(true));
      const callbackActor = gc.registerResource(vtkActor.newInstance());
      callbackActor.setMapper(callbackMapper);
      renderer.addActor(callbackActor);
      renderer.addActor(actor);
      renderer.resetCamera(actor.getMapper().getBounds());
      renderWindow.render();
      expect(Array.from(readCenterPixel(view))).toEqual([255, 255, 255, 255]);
      gc.releaseResources();
    }
  );

  it.skipIf(__VTK_TEST_NO_WEBGL__)(
    'frees what a hidden actor loses and keeps the rest',
    () => {
      const gc = testUtils.createGarbageCollector();
      const { tracker, renderer, renderWindow, emptySceneObjects } =
        createTrackedRenderView(gc);
      const actor = createConeActor(gc);
      const texture = gc.registerResource(vtkTexture.newInstance());
      texture.setJsImageData(new ImageData(2, 2));
      actor.addTexture(texture);
      renderer.addActor(actor);
      renderer.resetCamera();
      const countObjects = () => {
        renderWindow.render();
        return tracker.count() - emptySceneObjects;
      };

      const shown = countObjects();
      actor.setVisibility(false);
      expect(countObjects()).toBe(shown);
      actor.removeTexture(texture);
      expect(countObjects()).toBe(shown - 1);
      actor.setMapper(createConeActor(gc).getMapper());
      expect(countObjects()).toBe(0);
      actor.setVisibility(true);
      expect(countObjects()).toBe(shown - 1);
      gc.releaseResources();
    }
  );
});
