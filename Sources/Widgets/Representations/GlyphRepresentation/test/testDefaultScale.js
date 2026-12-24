import { it, expect } from 'vitest';
import vtkGlyphRepresentation from 'vtk.js/Sources/Widgets/Representations/GlyphRepresentation';
import vtkStateBuilder from 'vtk.js/Sources/Widgets/Core/StateBuilder';

it('vtkGlyphRepresentation scales its glyphs by the default scale', () => {
  const state = vtkStateBuilder
    .createBuilder()
    .addStateFromMixin({
      labels: ['handle'],
      mixins: ['origin'],
      name: 'handle',
      initialValues: { origin: [0, 0, 0] },
    })
    .build();
  const representation = vtkGlyphRepresentation.newInstance({
    labels: ['handle'],
    defaultScale: 3,
  });
  representation.setInputData(state);

  representation.update();
  expect(representation.getDefaultScale()).toBe(3);
  expect(representation.getMapper().getScaleFactor()).toBe(3);

  representation.setDefaultScale(7);
  representation.update();
  expect(representation.getDefaultScale()).toBe(7);
  expect(representation.getMapper().getScaleFactor()).toBe(7);
});
