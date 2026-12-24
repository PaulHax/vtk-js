import { it, expect } from 'vitest';
import vtkCubeAxesActor from 'vtk.js/Sources/Rendering/Core/CubeAxesActor';
import vtkProperty from 'vtk.js/Sources/Rendering/Core/Property';

it.each([
  ['a property', (actor, property) => actor.setProperty(property)],
  [
    'a port and a property',
    (actor, property) => actor.setProperty(0, property),
  ],
])('vtkCubeAxesActor shares its property with the grid, given %s', (_, set) => {
  const actor = vtkCubeAxesActor.newInstance();
  const property = vtkProperty.newInstance();

  expect(set(actor, property)).toBe(true);

  expect(actor.getProperty()).toBe(property);
  expect(actor.getGridActor().getProperty()).toBe(property);
});
