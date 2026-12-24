import { it, expect } from 'vitest';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import { ColorSpace } from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction/Constants';

import colorMaps from '../ColorMaps.json';

import createScalarMap from './createScalarMap';
import baseline from './testColorTransferFunctionPresets.png';
import baseline2 from './testColorTransferFunctionPresets2.png';

const MAX_NUMBER_OF_PRESETS = 200;
const NUMBER_PER_LINE = 20;

it.skipIf(__VTK_TEST_NO_WEBGL__)('Test ColorTransferFunction Presets', () => {
  const gc = testUtils.createGarbageCollector();
  expect('rendering', 'vtkMapper ColorTransferFunction Presets').toBeTruthy();

  // Create some control UI
  const container = document.querySelector('body');
  const renderWindowContainer = gc.registerDOMElement(
    document.createElement('div')
  );
  container.appendChild(renderWindowContainer);

  // create what we will view
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  renderer.setBackground(0.0, 0.0, 0.0);

  // Add one with default LUT
  // renderer.addActor(createScalarMap(0, 0));

  let count = 0;
  allowLogs('error', /ColorSpace CIELAB not supported/);
  colorMaps.forEach((preset) => {
    if (preset.RGBPoints && count < MAX_NUMBER_OF_PRESETS) {
      const i = count % NUMBER_PER_LINE;
      const j = Math.floor(count / NUMBER_PER_LINE);
      const actor = createScalarMap(i * 0.5, j * 1.25, preset, gc);
      if (preset.ColorSpace === 'CIELAB') {
        expect(actor.getMapper().getLookupTable().getColorSpace()).toBe(
          ColorSpace.RGB
        );
      }
      renderer.addActor(actor);
      count += 1;
    }
  });

  // now create something to view it, in this case webgl
  const glwindow = gc.registerResource(renderWindow.newAPISpecificView());
  glwindow.setContainer(renderWindowContainer);
  renderWindow.addView(glwindow);
  glwindow.setSize(
    50 * NUMBER_PER_LINE,
    150 * Math.floor(count / NUMBER_PER_LINE)
  );

  const camera = renderer.getActiveCamera();
  renderer.resetCamera();
  camera.zoom(1.45);
  renderWindow.render();

  const promise = glwindow
    .captureNextImage()
    .then((image) =>
      testUtils.compareImages(
        image,
        [baseline, baseline2],
        'Rendering/Core/ColorTransferFunction/testColorTransferFunctionPresets',
        4.8
      )
    )
    .finally(gc.releaseResources);
  renderWindow.render();
  return promise;
});
