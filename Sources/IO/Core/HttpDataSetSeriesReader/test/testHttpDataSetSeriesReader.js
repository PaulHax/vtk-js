import { it, expect, vi } from 'vitest';
import vtkHttpDataSetSeriesReader from 'vtk.js/Sources/IO/Core/HttpDataSetSeriesReader';

// A series of one point whose arrays are served from memory
function createReader() {
  const createArray = (vtkClass, name, numberOfComponents) => ({
    vtkClass,
    name,
    numberOfComponents,
    dataType: 'Float32Array',
    size: numberOfComponents,
    ref: { basepath: 'data', id: `series-${name}` },
  });
  const files = {
    'series/index.json': () => ({ series: [{ url: '0', timeStep: 0 }] }),
    'series/0/index.json': () => ({
      vtkClass: 'vtkPolyData',
      points: createArray('vtkPoints', 'points', 3),
      pointData: {
        vtkClass: 'vtkDataSetAttributes',
        arrays: [
          { data: createArray('vtkDataArray', 'pressure', 1) },
          { data: createArray('vtkDataArray', 'temperature', 1) },
        ],
      },
    }),
  };
  return vtkHttpDataSetSeriesReader.newInstance({
    dataAccessHelper: {
      fetchJSON: async (_, url) => files[url](),
      fetchArray: async (_, baseURL, array) => {
        array.values = new Float32Array(array.size);
        delete array.ref;
        return array;
      },
    },
  });
}

it('vtkHttpDataSetSeriesReader loads the enabled arrays on demand', async () => {
  const reader = createReader();
  await reader.setUrl('series');
  const pointData = reader.getOutputData().getPointData();
  expect(pointData.getNumberOfArrays()).toBe(0);

  reader.enableArray('pointData', 'pressure', false);
  reader.loadData();

  await vi.waitFor(() =>
    expect(pointData.getArrayByName('temperature')).toBeTruthy()
  );
  expect(pointData.getArrayByName('pressure')).toBeNull();
});
