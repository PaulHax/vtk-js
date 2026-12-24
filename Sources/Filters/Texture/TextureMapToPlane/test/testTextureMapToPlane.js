import { it, expect, vi } from 'vitest';
import vtkCubeSource from 'vtk.js/Sources/Filters/Sources/CubeSource';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkTextureMapToPlane from 'vtk.js/Sources/Filters/Texture/TextureMapToPlane';

it('Test vtkTextureMapToPlane instance', () => {
  expect(
    vtkTextureMapToPlane,
    'Make sure the class definition exists'
  ).toBeTruthy();
  const instance = vtkTextureMapToPlane.newInstance();
  expect(instance).toBeTruthy();
});

it('Test vtkTextureMapToPlane TCoords generation', () => {
  const cubeSource = vtkCubeSource.newInstance();
  const cube = cubeSource.getOutputData();
  cube.getPointData().setTCoords(null);
  const planeTextureFilter = vtkTextureMapToPlane.newInstance();
  planeTextureFilter.setInputData(cube);
  planeTextureFilter.setPoint1(0.5, 0, 0);
  planeTextureFilter.setPoint2(0, 0.5, 0);
  planeTextureFilter.setAutomaticPlaneGeneration(0);
  const warn = vi.spyOn(console, 'warn');
  planeTextureFilter.update();
  expect(warn).not.toHaveBeenCalled();
  warn.mockRestore();

  const generatedTCoords = planeTextureFilter
    .getOutputData()
    .getPointData()
    .getTCoords()
    .getData();

  const expectedData = [
    -1, -1, -1, -1, -1, 1, -1, 1, 1, -1, 1, -1, 1, 1, 1, 1, -1, -1, -1, -1, 1,
    -1, 1, -1, -1, 1, -1, 1, 1, 1, 1, 1, -1, -1, 1, -1, -1, 1, 1, 1, -1, -1, 1,
    -1, -1, 1, 1, 1,
  ];

  expect(generatedTCoords).toHaveLength(expectedData.length);
  for (let i = 0; i < generatedTCoords.length; i++) {
    expect(generatedTCoords[i]).toBe(expectedData[i]);
  }
});

it('Test vtkTextureMapToPlane TCoords generation automatic', () => {
  const cubeSource = vtkCubeSource.newInstance();
  const cube = cubeSource.getOutputData();
  cube.getPointData().setTCoords(null);
  const planeTextureFilter = vtkTextureMapToPlane.newInstance();
  planeTextureFilter.setInputData(cube);
  planeTextureFilter.setAutomaticPlaneGeneration(1);
  planeTextureFilter.update();

  const generatedTCoords = planeTextureFilter
    .getOutputData()
    .getPointData()
    .getTCoords()
    .getData();

  const expectedData = [
    0, 0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0,
    1, 0, 1, 1, 1, 1, 1, 0, 0, 1, 0, 0, 1, 1, 1, 0, 0, 1, 0, 0, 1, 1, 1,
  ];

  expect(generatedTCoords).toHaveLength(expectedData.length);
  for (let i = 0; i < generatedTCoords.length; i++) {
    expect(generatedTCoords[i]).toBe(expectedData[i]);
  }
});

it('Test vtkTextureMapToPlane TCoords of an odd number of points', () => {
  const plane = vtkPlaneSource.newInstance({ xResolution: 2, yResolution: 2 });
  const planeTextureFilter = vtkTextureMapToPlane.newInstance();
  planeTextureFilter.setInputConnection(plane.getOutputPort());

  const tcoords = planeTextureFilter
    .getOutputData()
    .getPointData()
    .getTCoords();
  expect(tcoords.getNumberOfTuples()).toBe(9);
  expect(tcoords.getData()).toEqual(
    plane.getOutputData().getPointData().getTCoords().getData()
  );
});
