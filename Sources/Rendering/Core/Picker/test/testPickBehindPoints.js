import { it, expect } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkCellPicker from 'vtk.js/Sources/Rendering/Core/CellPicker';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkPointGaussianMapper from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper';
import vtkPointPicker from 'vtk.js/Sources/Rendering/Core/PointPicker';
import vtkPointSet from 'vtk.js/Sources/Common/DataModel/PointSet';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';

const PICKERS = {
  vtkCellPicker: () => vtkCellPicker.newInstance(),
  vtkPointPicker: () => vtkPointPicker.newInstance(),
  'vtkPointPicker with useCells': () =>
    vtkPointPicker.newInstance({ useCells: true }),
};

// The bounds of each contain the picking ray, which hits none of the points.
const SET_POINTS = {
  'prepared pages': (mapper) =>
    mapper.setPreparedPointPages({ bounds: [-1, 1, -1, 1, 1, 1] }),
  'a point set': (mapper) => {
    const pointSet = vtkPointSet.newInstance();
    pointSet.getPoints().setData(Float32Array.of(-1, -1, 1, 1, 1, 1), 3);
    mapper.setInputData(pointSet);
  },
};

it.each(
  Object.keys(PICKERS).flatMap((picker) =>
    Object.keys(SET_POINTS).map((points) => [picker, points])
  )
)('%s picks a mesh behind %s', (pickerName, pointsName) => {
  const gc = testUtils.createGarbageCollector();
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView());
  view.setContainer(testUtils.createRenderContainer(gc));
  renderWindow.addView(view);
  view.setSize(400, 400);

  const addActor = (mapper) => {
    const actor = gc.registerResource(vtkActor.newInstance());
    actor.setMapper(gc.registerResource(mapper));
    renderer.addActor(actor);
    return actor;
  };
  const pointMapper = vtkPointGaussianMapper.newInstance();
  SET_POINTS[pointsName](pointMapper);
  addActor(pointMapper);
  const meshMapper = vtkMapper.newInstance();
  meshMapper.setInputConnection(
    vtkPlaneSource
      .newInstance({ xResolution: 2, yResolution: 2 })
      .getOutputPort()
  );
  const mesh = addActor(meshMapper);
  renderer.resetCamera();

  const picker = PICKERS[pickerName]();
  picker.pick([200, 200, 0], renderer);
  expect(picker.getActors()).toHaveLength(1);
  expect(picker.getActors()[0]).toBe(mesh);
  gc.releaseResources();
});
