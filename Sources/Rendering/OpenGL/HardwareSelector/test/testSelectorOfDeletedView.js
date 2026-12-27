import { expect, it } from 'vitest';

import { createConeActor } from 'vtk.js/Sources/Testing/renderTestUtils';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import vtkHardwareSelector from 'vtk.js/Sources/Rendering/Core/HardwareSelector';
import vtkOpenGLRenderWindow from 'vtk.js/Sources/Rendering/OpenGL/RenderWindow';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';

const SIZE = 20;

function createView(gc, initialValues) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const view = vtkOpenGLRenderWindow.newInstance(initialValues);
  view.setContainer(testUtils.createRenderContainer(gc));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  return { renderWindow, view };
}

// The caller deletes the view
function createConeView(gc) {
  const { renderWindow, view } = createView(gc);
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const actor = createConeActor(gc);
  renderer.addActor(actor);
  renderer.resetCamera();
  renderWindow.render();
  return { actor, renderer, view };
}

async function pickProps(selector, { renderer, view }) {
  selector.attach(view, renderer);
  const nodes = await selector.selectAsync(renderer, 0, 0, SIZE - 1, SIZE - 1);
  return nodes.map((node) => node.getProperties().prop);
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'picks in another view when the view of its selector is deleted',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const first = createConeView(gc);
    const second = createConeView(gc);
    const selector = first.view.getSelector();
    expect(await pickProps(selector, first)).toEqual([first.actor]);
    expect(await pickProps(selector, second)).toEqual([second.actor]);

    first.view.delete();
    expect(await pickProps(selector, second)).toEqual([second.actor]);
    const third = createConeView(gc);
    expect(await pickProps(selector, third)).toEqual([third.actor]);
    second.view.delete();
    third.view.delete();
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'releases a view with a selector of the application',
  () => {
    const gc = testUtils.createGarbageCollector();
    const selector = gc.registerResource(vtkHardwareSelector.newInstance());
    const { renderWindow, view } = createView(gc, { selector });
    renderWindow.render();
    expect(() => view.releaseGraphicsResources()).not.toThrow();
    view.delete();
    gc.releaseResources();
  }
);
