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
    // The first frame would make the lookup table, which counts as an edit of
    // the mapper in the second frame.
    mapper.getLookupTable();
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

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU draws edited points, arrays and colors of spheres and sticks',
  async () => {
    const gc = testUtils.createGarbageCollector();
    // Values for the two points of a mapper, in a new array or in the array that
    // it has.
    const addArray = (mapper, name, values) =>
      mapper
        .getInputData()
        .getPointData()
        .addArray(
          vtkDataArray.newInstance({
            name,
            numberOfComponents: values.length / 2,
            values,
          })
        );
    const setValues = (mapper, name, values) => {
      const array = mapper.getInputData().getPointData().getArrayByName(name);
      array.getData().set(values);
      array.modified();
    };
    // Each step changes another input of the vertex buffers.
    const edits = {
      // The points keep their center.
      'moved points': ({ spheres, scaledSpheres, sticks }) =>
        [spheres, scaledSpheres, sticks].forEach((mapper) => {
          const points = mapper.getInputData().getPoints();
          points.getData()[0] -= 0.3;
          points.getData()[3] += 0.3;
          points.modified();
        }),
      'other arrays': ({ scaledSpheres, sticks }) => {
        addArray(scaledSpheres, 'size', Float32Array.of(0.1, 0.4));
        addArray(sticks, 'direction', Float32Array.of(0, 1, 0, 1, 0, 0));
      },
      'new sizes and directions': ({ scaledSpheres, sticks }) => {
        setValues(scaledSpheres, 'size', [0.4, 0.3]);
        setValues(sticks, 'direction', [1, 0, 0, 0, 1, 0]);
      },
      'an array of stick lengths and radii': ({ sticks }) => {
        addArray(sticks, 'scale', Float32Array.of(0.6, 0.1, 0.4, 0.2));
        sticks.setScaleArray('scale');
      },
      'new stick lengths and radii': ({ sticks }) =>
        setValues(sticks, 'scale', [0.4, 0.2, 0.6, 0.1]),
      colors: ({ spheres, sticks }) =>
        [spheres, sticks].forEach((mapper) => {
          addArray(mapper, 'colors', Uint8Array.of(255, 0, 0, 0, 255, 0));
          mapper.getInputData().getPointData().setActiveScalars('colors');
        }),
      'new colors': ({ spheres, sticks }) =>
        [spheres, sticks].forEach((mapper) =>
          setValues(mapper, 'colors', [0, 0, 255, 255, 0, 0])
        ),
      'hidden colors': ({ spheres, sticks }) =>
        [spheres, sticks].forEach((mapper) =>
          mapper.setScalarVisibility(false)
        ),
    };

    const scene = createScene(gc);
    let [previous] = await renderImages(scene);
    const names = Object.keys(edits);
    for (let i = 0; i < names.length; i++) {
      edits[names[i]](scene);
      const [edited] = await renderImages(scene);
      const newScene = createScene(gc);
      names.slice(0, i + 1).forEach((name) => edits[name](newScene));
      const [expected] = await renderImages(newScene);
      expect(edited, names[i]).not.toBe(previous);
      await testUtils.compareImages(edited, [expected], names[i], SAME_IMAGE);
      previous = edited;
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU reads the radius of spheres and sticks only after an edit',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const scene = createScene(gc);
    const { renderWindow, spheres, scaledSpheres, sticks } = scene;
    const mappers = { spheres, scaledSpheres, sticks };
    const [renderer] = renderWindow.getRenderers();
    const readers = new Set();
    Object.entries(mappers).forEach(([name, mapper], i) => {
      renderer.getActors()[i].setMapper({
        ...mapper,
        getRadius: () => {
          readers.add(name);
          return mapper.getRadius();
        },
      });
    });
    const findReaders = async () => {
      readers.clear();
      await renderImages(scene);
      return [...readers];
    };

    expect(await findReaders()).toEqual(['spheres', 'scaledSpheres', 'sticks']);
    expect(await findReaders()).toEqual([]);
    renderer.getActiveCamera().azimuth(10);
    expect(await findReaders()).toEqual([]);
    spheres.setRadius(0.4);
    expect(await findReaders()).toEqual(['spheres']);
    expect(await findReaders()).toEqual([]);
  }
);
