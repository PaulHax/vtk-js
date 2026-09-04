import { expect, it } from 'vitest';

import testUtils from 'vtk.js/Sources/Testing/testUtils';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'classifies renderer lights once for mapper shader decisions',
  () => {
    const gc = testUtils.createGarbageCollector();
    const container = gc.registerDOMElement(document.createElement('div'));
    document.body.appendChild(container);
    const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
    const renderer = gc.registerResource(vtkRenderer.newInstance());
    renderWindow.addRenderer(renderer);
    const view = gc.registerResource(renderWindow.newAPISpecificView());
    view.setContainer(container);
    view.setSize(16, 16);
    renderWindow.addView(view);

    renderWindow.render();
    const openGLRenderer = view.getViewNodeFor(renderer);
    expect(openGLRenderer.getLightingCount()).toBe(1);
    expect(openGLRenderer.getLightingComplexity()).toBe(1);

    const light = renderer.getLightsByReference()[0];
    light.setIntensity(0.5);
    renderWindow.render();
    expect(openGLRenderer.getLightingComplexity()).toBe(2);

    light.setPositional(true);
    renderWindow.render();
    expect(openGLRenderer.getLightingComplexity()).toBe(3);

    gc.releaseResources();
  }
);
