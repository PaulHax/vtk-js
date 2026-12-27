import { it, expect } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkCellPicker from 'vtk.js/Sources/Rendering/Core/CellPicker';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';
import vtkWindowedSincPolyDataFilter from 'vtk.js/Sources/Filters/General/WindowedSincPolyDataFilter';

function createArray(name, size) {
  return vtkDataArray.newInstance({ name, values: new Float32Array(size) });
}

it('vtkWindowedSincPolyDataFilter adds the error arrays to its output only', () => {
  const input = vtkSphereSource
    .newInstance({ thetaResolution: 12, phiResolution: 12 })
    .getOutputData();
  const numberOfPoints = input.getPoints().getNumberOfPoints();
  const numberOfPolys = input.getNumberOfPolys();
  const pointArray = createArray('temperature', numberOfPoints);
  const cellArray = createArray('pressure', numberOfPolys);
  const fieldArray = createArray('time', 1);
  input.getPointData().setScalars(pointArray);
  input.getCellData().setScalars(cellArray);
  input.getFieldData().addArray(fieldArray);

  const filter = vtkWindowedSincPolyDataFilter.newInstance({
    generateErrorScalars: 1,
    generateErrorVectors: 1,
  });
  filter.setInputData(input);

  // The second update reuses the output of the first one
  [0.1, 0.05].forEach((passBand) => {
    filter.setPassBand(passBand);
    const output = filter.getOutputData();

    const before = [];
    const after = [];
    const moves = [];
    for (let i = 0; i < numberOfPoints; i++) {
      input.getPoints().getPoint(i, before);
      output.getPoints().getPoint(i, after);
      moves.push(...after.map((value, axis) => value - before[axis]));
    }
    const distances = Array.from({ length: numberOfPoints }, (_, i) =>
      Math.hypot(...moves.slice(3 * i, 3 * i + 3))
    );
    expect(Math.max(...distances)).toBeGreaterThan(0);

    const outputPointData = output.getPointData();
    const errorVectors = outputPointData.getVectors().getData();
    const errorScalars = outputPointData.getScalars().getData();
    expect(errorVectors).toEqual(new Float32Array(moves));
    distances.forEach((distance, i) =>
      expect(errorScalars[i]).toBeCloseTo(distance, 6)
    );

    // The arrays of the input are passed on
    expect(outputPointData.getArrayByName('temperature')).toBe(pointArray);
    expect(output.getCellData().getScalars()).toBe(cellArray);
    expect(output.getFieldData().getArrayByName('time')).toBe(fieldArray);
    expect(output.getNumberOfPolys()).toBe(numberOfPolys);

    // The input itself does not change
    expect(input.getPointData().getScalars()).toBe(pointArray);
    expect(input.getPointData().getVectors()).toBeFalsy();
    expect(input.getNumberOfPolys()).toBe(numberOfPolys);
  });
});

it.each([20, 0])(
  'vtkWindowedSincPolyDataFilter keeps an earlier input with %i iterations',
  (numberOfIterations) => {
    const [first, second] = [12, 8].map((resolution) =>
      vtkSphereSource
        .newInstance({ thetaResolution: resolution, phiResolution: resolution })
        .getOutputData()
    );
    const counts = (polyData) => [
      polyData.getNumberOfPoints(),
      polyData.getNumberOfPolys(),
    ];
    const firstCounts = counts(first);
    const filter = vtkWindowedSincPolyDataFilter.newInstance({
      numberOfIterations,
    });

    filter.setInputData(first);
    filter.update();
    filter.setInputData(second);
    expect(counts(filter.getOutputData())).toEqual(counts(second));
    expect(counts(first)).toEqual(firstCounts);

    filter.setInputData(first);
    expect(counts(filter.getOutputData())).toEqual(firstCounts);
  }
);

it('vtkWindowedSincPolyDataFilter gives a surface that can be picked after each change', () => {
  const gc = testUtils.createGarbageCollector();
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView());
  view.setContainer(testUtils.createRenderContainer(gc));
  renderWindow.addView(view);
  view.setSize(400, 400);

  // The source writes each new mesh into the cells of the one before
  const source = vtkSphereSource.newInstance({
    thetaResolution: 6,
    phiResolution: 6,
  });
  const filter = vtkWindowedSincPolyDataFilter.newInstance();
  filter.setInputConnection(source.getOutputPort());
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(filter.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);
  renderer.resetCamera();

  const pickedDepths = () =>
    [135, 200, 265].map((x) => {
      const picker = vtkCellPicker.newInstance();
      picker.pick([x, 200, 0], renderer);
      return picker.getPickPosition()[2];
    });
  [6, 24].forEach((resolution) => {
    source.setThetaResolution(resolution);
    source.setPhiResolution(resolution);
    // The camera looks at the sphere from +z
    pickedDepths().forEach((z) => expect(z).toBeGreaterThan(0.1));
  });
  gc.releaseResources();
});

it('vtkWindowedSincPolyDataFilter keeps scalars that were set on its output', () => {
  const input = vtkSphereSource.newInstance().getOutputData();
  const filter = vtkWindowedSincPolyDataFilter.newInstance();
  filter.setInputData(input);
  const colors = createArray('curvature', input.getNumberOfPoints());
  filter.getOutputData().getPointData().setScalars(colors);

  filter.setPassBand(0.2);
  expect(filter.getOutputData().getPointData().getScalars()).toBe(colors);
});
