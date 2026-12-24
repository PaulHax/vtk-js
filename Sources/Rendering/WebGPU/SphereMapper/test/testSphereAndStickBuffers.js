import { expect, it, onTestFinished } from 'vitest';

import testUtils from 'vtk.js/Sources/Testing/testUtils';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkSphereMapper from 'vtk.js/Sources/Rendering/Core/SphereMapper';
import vtkStickMapper from 'vtk.js/Sources/Rendering/Core/StickMapper';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';

const VIEW_SIZE = 64;
// Not one pixel of the view may differ.
const SAME_IMAGE = { pixelThreshold: 0, mismatchTolerance: 0.01 };

// A row of points, each with a size for a sphere and a direction for a stick.
function createRow(gc, y, numberOfPoints) {
  const xs = Array.from(
    { length: numberOfPoints },
    (_, i) => i - (numberOfPoints - 1) / 2
  );
  const polyData = gc.registerResource(vtkPolyData.newInstance());
  polyData
    .getPoints()
    .setData(Float32Array.from(xs.flatMap((x) => [x, y, 0])), 3);
  const arrays = {
    size: xs.map(() => 0.2),
    direction: xs.flatMap(() => [0, 1, 0]),
  };
  Object.entries(arrays).forEach(([name, values]) => {
    polyData.getPointData().addArray(
      vtkDataArray.newInstance({
        name,
        numberOfComponents: values.length / numberOfPoints,
        values: Float32Array.from(values),
      })
    );
  });
  return polyData;
}

// Spheres of one radius, spheres with a scale array, and sticks, in rows.
function createScene(gc, numberOfViews = 1, viewValues = {}) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);

  const spheres = vtkSphereMapper.newInstance({ radius: 0.3 });
  const scaledSpheres = vtkSphereMapper.newInstance();
  scaledSpheres.setScaleArray('size');
  const sticks = vtkStickMapper.newInstance({ radius: 0.2, length: 0.4 });
  sticks.setOrientationArray('direction');
  [spheres, scaledSpheres, sticks].forEach((mapper, row) => {
    mapper.setInputData(createRow(gc, 1 - row, 2));
    const actor = gc.registerResource(vtkActor.newInstance());
    actor.setMapper(gc.registerResource(mapper));
    renderer.addActor(actor);
  });
  // The bounds of the points leave out the sizes.
  renderer.resetCamera([-2, 2, -1.5, 1.5, -0.5, 0.5]);

  const views = Array.from({ length: numberOfViews }, () => {
    const view = gc.registerResource(
      renderWindow.newAPISpecificView('WebGPU', viewValues)
    );
    view.setContainer(testUtils.createRenderContainer(gc, VIEW_SIZE));
    renderWindow.addView(view);
    view.setSize(VIEW_SIZE, VIEW_SIZE);
    return view;
  });
  return { renderWindow, views, spheres, scaledSpheres, sticks };
}

// Renders one frame and resolves with the image of each view.
function renderImages({ renderWindow, views }) {
  const captures = views.map((view) => view.captureNextImage());
  renderWindow.render();
  return Promise.all(captures);
}

// Checks that an edit of a scene that was rendered before gives the same image
// as the same edit of a new scene.
async function expectEditToRender(name, edit) {
  const gc = testUtils.createGarbageCollector();
  const scene = createScene(gc);
  const [original] = await renderImages(scene);
  edit(scene, gc);
  const [edited] = await renderImages(scene);

  const newScene = createScene(gc);
  edit(newScene, gc);
  const [expected] = await renderImages(newScene);
  expect(edited).not.toBe(original);
  await testUtils.compareImages(edited, [expected], name, SAME_IMAGE);
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU draws the same spheres and sticks in all views of a device',
  async () => {
    const webGPUConfiguration = vtkWebGPUConfiguration.newInstance();
    onTestFinished(() => {
      webGPUConfiguration.finalize();
      webGPUConfiguration.delete();
    });
    const gc = testUtils.createGarbageCollector();
    const [expected] = await renderImages(createScene(gc));

    const images = await renderImages(
      createScene(gc, 2, { webGPUConfiguration })
    );
    await Promise.all(
      images.map((image, i) =>
        testUtils.compareImages(image, [expected], `view ${i}`, SAME_IMAGE)
      )
    );
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU draws more spheres and sticks of the same radius',
  () =>
    expectEditToRender('more points', ({ spheres, sticks }, gc) => {
      spheres.setInputData(createRow(gc, 1, 4));
      sticks.setInputData(createRow(gc, -1, 4));
    })
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU draws a new sphere scale factor and stick length',
  () =>
    expectEditToRender('new sizes', ({ scaledSpheres, sticks }) => {
      scaledSpheres.setScaleFactor(2);
      sticks.setLength(0.8);
    })
);
