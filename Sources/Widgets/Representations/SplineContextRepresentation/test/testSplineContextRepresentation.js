import { it, expect } from 'vitest';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import generateState from 'vtk.js/Sources/Widgets/Widgets3D/SplineWidget/state';
import vtkSplineContextRepresentation from 'vtk.js/Sources/Widgets/Representations/SplineContextRepresentation';

function createState(origins) {
  const state = generateState();
  origins.forEach((origin) => state.addHandle().setOrigin(origin));
  return state;
}

const createRepresentation = () =>
  vtkSplineContextRepresentation.newInstance({ labels: ['handles'] });

function getArea(representation) {
  const [areaActor] = representation.getActors();
  return areaActor.getMapper().getInputData();
}

const createSquareState = (x) =>
  createState([
    [x, 0, 0],
    [x + 1, 0, 0],
    [x + 1, 1, 0],
    [x, 1, 0],
  ]);

it('vtkSplineContextRepresentation shows the state that replaces another one', () => {
  const representation = createRepresentation();
  [0, 10].forEach((x) => {
    representation.setInputData(createSquareState(x));
    const area = getArea(representation);
    expect(area.getNumberOfPolys()).toBeGreaterThan(0);
    const [xMin, xMax] = area.getBounds();
    expect((xMin + xMax) / 2).toBeCloseTo(x + 0.5);
  });
});

it('vtkSplineContextRepresentation triangulates its area once per change', () => {
  const state = createState([
    [0, 0, 0],
    [1, 1, 0],
    [1, 0, 0],
    [0, 1, 0],
  ]);
  const representation = createRepresentation();
  representation.setInputData(state);

  // The outline crosses itself, which each triangulation reports.
  allowLogs('warn', /Triangulation failed/);
  getArea(representation);

  state.getHandleList()[1].setOrigin([2, 2, 0]);
  allowLogs('warn', /Triangulation failed/);
  const [, xMax] = getArea(representation).getBounds();
  expect(xMax).toBeGreaterThan(2);
});
