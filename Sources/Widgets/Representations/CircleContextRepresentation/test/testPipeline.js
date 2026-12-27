import { it, expect } from 'vitest';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkCircleContextRepresentation from 'vtk.js/Sources/Widgets/Representations/CircleContextRepresentation';
import vtkCircleSource from 'vtk.js/Sources/Filters/Sources/CircleSource';

it('vtkCircleContextRepresentation uses the pipeline given to it', () => {
  const glyph = vtkCircleSource.newInstance();
  const withGlyph = vtkCircleContextRepresentation.newInstance({
    _pipeline: { glyph },
  });
  expect(withGlyph.getGlyph()).toBe(glyph);

  // The circle stays the default glyph of a partial pipeline
  const actor = vtkActor.newInstance();
  const withActor = vtkCircleContextRepresentation.newInstance({
    _pipeline: { actor },
  });
  expect(withActor.getActor()).toBe(actor);
  expect(withActor.getGlyph().isA('vtkCircleSource')).toBe(true);
});

it('vtkCircleContextRepresentation takes a pipeline by its former name', () => {
  const glyph = vtkCircleSource.newInstance();
  const representation = vtkCircleContextRepresentation.newInstance({
    pipeline: { glyph },
  });
  expect(representation.getGlyph()).toBe(glyph);
});
