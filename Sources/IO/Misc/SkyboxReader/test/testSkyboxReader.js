import { it, expect, onTestFinished } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import vtkSkyboxReader from 'vtk.js/Sources/IO/Misc/SkyboxReader';

it('vtkSkyboxReader fetches a url without a data access helper', async () => {
  const faceMapping = [{ fileName: 'front.jpg', transform: { flipX: true } }];
  const zip = zipSync({
    'index.json': strToU8(JSON.stringify({ skybox: { faceMapping } })),
  });
  const url = URL.createObjectURL(new Blob([zip]));
  onTestFinished(() => URL.revokeObjectURL(url));

  const reader = vtkSkyboxReader.newInstance();
  await reader.setUrl(url);

  expect(reader.getFaceMapping()).toEqual(faceMapping);
});
