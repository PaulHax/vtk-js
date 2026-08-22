import { it, expect } from 'vitest';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImagePointDataIterator from 'vtk.js/Sources/Imaging/Core/ImagePointDataIterator';

it('vtkImagePointDataIterator walks the spans of a one row stencil', () => {
  const extent = [0, 3, 0, 0, 0, 0];
  const image = vtkImageData.newInstance({ extent });
  // Inside the stencil for x in [1, 3)
  const stencil = {
    getExtent: () => extent,
    extentListLengths: Int32Array.of(2),
    extentLists: Int32Array.of(1, 3),
  };

  const iterator = vtkImagePointDataIterator.newInstance();
  iterator.initialize(image, null, stencil);

  const spans = [];
  for (; !iterator.isAtEnd() && spans.length < 4; iterator.nextSpan()) {
    spans.push([
      iterator.getId(),
      iterator.spanEndId(),
      iterator.isInStencil(),
    ]);
  }
  expect(spans).toEqual([
    [0, 1, false],
    [1, 3, true],
    [3, 4, false],
  ]);
});
