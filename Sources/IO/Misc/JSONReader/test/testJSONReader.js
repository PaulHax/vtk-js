import { it, expect, onTestFinished } from 'vitest';
import vtkJSONReader from 'vtk.js/Sources/IO/Misc/JSONReader';

it('vtkJSONReader fetches a url without a data access helper', async () => {
  const data = { values: [1, 2, 3] };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)]));
  onTestFinished(() => URL.revokeObjectURL(url));

  const reader = vtkJSONReader.newInstance();
  expect(await reader.setUrl(url)).toBe(true);

  expect(reader.getOutputData()).toEqual(data);
});
