import { it, expect } from 'vitest';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';

// ---------------------------------------------------------------------------
// Test: multiSample validation
// ---------------------------------------------------------------------------

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU multiSample only accepts 1 and 4',
  () => {
    const gc = testUtils.createGarbageCollector();
    const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
    const apiView = gc.registerResource(
      renderWindow.newAPISpecificView('WebGPU')
    );

    allowLogs('error', /Invalid multiSample value/, 2);
    try {
      expect(apiView.getMultiSample(), 'MSAA is off by default').toBe(1);
      expect(apiView.setMultiSample(2), 'multiSample 2 rejected').toBe(false);
      expect(apiView.setMultiSample(3), 'multiSample 3 rejected').toBe(false);
      expect(apiView.getMultiSample(), 'rejected values are ignored').toBe(1);
      expect(apiView.setMultiSample(4), 'multiSample 4 accepted').not.toBe(
        false
      );
      expect(apiView.getMultiSample(), 'multiSample updated to 4').toBe(4);
    } finally {
      gc.releaseResources();
    }
  }
);

// ---------------------------------------------------------------------------
// Test: MSAA opaque + translucent rendering
// ---------------------------------------------------------------------------

it.skipIf(!__VTK_TEST_WEBGPU__)('Test WebGPU MSAA rendering', async () => {
  const gc = testUtils.createGarbageCollector();

  const container = document.querySelector('body');
  const renderWindowContainer = gc.registerDOMElement(
    document.createElement('div')
  );
  container.appendChild(renderWindowContainer);

  // ------ Scene setup ------
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  renderer.setBackground(0.32, 0.34, 0.43);

  // Opaque cone
  const coneSource = gc.registerResource(
    vtkConeSource.newInstance({ height: 1.0, resolution: 60 })
  );
  const coneMapper = gc.registerResource(vtkMapper.newInstance());
  coneMapper.setInputConnection(coneSource.getOutputPort());
  const coneActor = gc.registerResource(vtkActor.newInstance());
  coneActor.setMapper(coneMapper);
  renderer.addActor(coneActor);

  // Translucent sphere (exercises OrderIndependentTranslucentPass MSAA path)
  const sphereSource = gc.registerResource(
    vtkSphereSource.newInstance({ radius: 0.35, center: [0.3, 0.3, 0.0] })
  );
  const sphereMapper = gc.registerResource(vtkMapper.newInstance());
  sphereMapper.setInputConnection(sphereSource.getOutputPort());
  const sphereActor = gc.registerResource(vtkActor.newInstance());
  sphereActor.setMapper(sphereMapper);
  sphereActor.getProperty().setOpacity(0.5);
  sphereActor.getProperty().setColor(0.2, 0.6, 0.9);
  renderer.addActor(sphereActor);

  // ------ Render window view ------
  const apiView = gc.registerResource(
    renderWindow.newAPISpecificView('WebGPU')
  );
  apiView.setContainer(renderWindowContainer);
  renderWindow.addView(apiView);
  apiView.setSize(400, 400);
  apiView.setMultiSample(4);

  renderer.resetCamera();

  try {
    const promise = apiView.captureNextImage();
    renderWindow.render();
    const image = await promise;

    // The rendering completed without errors — this is the primary regression
    // check. MSAA misconfiguration (sample count mismatches, missing resolve
    // targets, etc.) would cause a GPU validation error before we get here.
    expect(
      image,
      'MSAA render produced an image without GPU errors'
    ).toBeTruthy();
  } finally {
    gc.releaseResources();
  }
});

// ---------------------------------------------------------------------------
// Test: the canvas follows a sample count change
// ---------------------------------------------------------------------------

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU canvas shows the new sample count after a change',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
    const renderer = gc.registerResource(vtkRenderer.newInstance());
    renderWindow.addRenderer(renderer);
    renderer.setBackground(0, 0, 0);
    const coneSource = gc.registerResource(
      vtkConeSource.newInstance({ height: 1.0, resolution: 7 })
    );
    const coneMapper = gc.registerResource(vtkMapper.newInstance());
    coneMapper.setInputConnection(coneSource.getOutputPort());
    const coneActor = gc.registerResource(vtkActor.newInstance());
    coneActor.setMapper(coneMapper);
    coneActor.getProperty().setLighting(false);
    renderer.addActor(coneActor);

    const apiView = gc.registerResource(
      renderWindow.newAPISpecificView('WebGPU')
    );
    apiView.setContainer(testUtils.createRenderContainer(gc, 100));
    renderWindow.addView(apiView);
    apiView.setSize(100, 100);
    await new Promise((resolve) => {
      const ready = apiView.onInitialized(() => {
        ready.unsubscribe();
        resolve();
      });
      apiView.initialize();
    });
    renderer.resetCamera();

    // A WebGPU canvas can be read only in the task that rendered it.
    const show = () => {
      renderWindow.render();
      const canvas = apiView.getCanvas();
      const copy = document.createElement('canvas');
      copy.width = canvas.width;
      copy.height = canvas.height;
      const context = copy.getContext('2d');
      context.drawImage(canvas, 0, 0);
      return Array.from(
        context.getImageData(0, 0, canvas.width, canvas.height).data
      );
    };

    try {
      const single = show();
      apiView.setMultiSample(4);
      const multi = show();
      apiView.setMultiSample(1);
      const singleAgain = show();

      // Partly covered edge pixels take intermediate values only with MSAA.
      const intermediate = (image) =>
        image.filter((value, i) => i % 4 === 0 && value > 10 && value < 245)
          .length;
      expect(intermediate(multi)).toBeGreaterThan(intermediate(single) + 20);
      expect(singleAgain).toEqual(single);
    } finally {
      gc.releaseResources();
    }
  }
);
