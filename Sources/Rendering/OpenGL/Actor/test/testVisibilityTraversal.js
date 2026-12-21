import { describe, expect, it, vi } from 'vitest';

import {
  createConeActor,
  createTrackedRenderView,
} from 'vtk.js/Sources/Testing/renderTestUtils';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import vtkOpenGLActor from 'vtk.js/Sources/Rendering/OpenGL/Actor';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';

describe('vtkOpenGLActor visibility traversal', () => {
  it('retains mapper nodes while hidden and rebuilds them when visible again', () => {
    let visible = false;
    const mapper = {};
    const textures = [];
    const renderable = {
      getMapper: vi.fn(() => mapper),
      getNestedVisibility: vi.fn(() => visible),
      getTextures: vi.fn(() => textures),
    };
    let mapperNodeVisited = false;
    const mapperNode = {
      delete: vi.fn(),
      getRenderable: () => mapper,
      getViewNodeFor: (dataObject) =>
        dataObject === mapper ? mapperNode : undefined,
      getVisited: () => mapperNodeVisited,
      isA: () => false,
      setParent: vi.fn(),
      setRenderable: vi.fn(),
      setVisited: (visited) => {
        mapperNodeVisited = visited;
      },
      traverse: vi.fn(),
    };

    const actorNode = vtkOpenGLActor.newInstance({ renderable });
    const createNode = vi.fn(() => mapperNode);
    actorNode.setMyFactory({ createNode });
    const renderWindowNode = { getContext: () => ({}) };
    const rendererNode = {
      getLastAncestorOfType: () => renderWindowNode,
      isA: (className) => className === 'vtkOpenGLRenderer',
    };
    actorNode.setParent(rendererNode);

    const buildPass = {
      getOperation: () => 'buildPass',
      getTraverseOperation: () => undefined,
    };

    actorNode.traverse(buildPass);
    expect(renderable.getMapper).not.toHaveBeenCalled();
    expect(mapperNode.traverse).not.toHaveBeenCalled();

    visible = true;
    actorNode.traverse(buildPass);
    expect(createNode).toHaveBeenCalledTimes(1);
    expect(mapperNode.traverse).toHaveBeenCalledTimes(1);
    expect(actorNode.getViewNodeFor(mapper)).toBe(mapperNode);

    visible = false;
    actorNode.traverse(buildPass);
    expect(mapperNode.traverse).toHaveBeenCalledTimes(1);
    expect(actorNode.getViewNodeFor(mapper)).toBe(mapperNode);

    visible = true;
    actorNode.traverse(buildPass);
    expect(createNode).toHaveBeenCalledTimes(1);
    expect(mapperNode.delete).not.toHaveBeenCalled();
    expect(mapperNode.traverse).toHaveBeenCalledTimes(2);
  });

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
