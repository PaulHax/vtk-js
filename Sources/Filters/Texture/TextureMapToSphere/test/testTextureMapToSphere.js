import { it, expect, vi } from 'vitest';
import vtkCubeSource from 'vtk.js/Sources/Filters/Sources/CubeSource';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';
import vtkTextureMapToSphere from 'vtk.js/Sources/Filters/Texture/TextureMapToSphere';

it('Test vtkTextureMapToSphere instance', () => {
  expect(
    vtkTextureMapToSphere,
    'Make sure the class definition exists'
  ).toBeTruthy();
  const instance = vtkTextureMapToSphere.newInstance();
  expect(instance).toBeTruthy();
});

it('Test vtkTextureMapToSphere TCoords generation', () => {
  const cubeSource = vtkCubeSource.newInstance();
  const cube = cubeSource.getOutputData();
  cube.getPointData().setTCoords(null);
  const sphereTextureFilter = vtkTextureMapToSphere.newInstance();
  sphereTextureFilter.setInputData(cube);
  const warn = vi.spyOn(console, 'warn');
  sphereTextureFilter.update();
  expect(warn).not.toHaveBeenCalled();
  warn.mockRestore();

  const generatedTCoords = sphereTextureFilter
    .getOutputData()
    .getPointData()
    .getTCoords()
    .getData();

  // prettier-ignore
  const expectedData = [
    0.75, 0.695913,
    0.75, 0.304087,
    0.75, 0.695913,
    0.75, 0.304087,
    0.25, 0.695913,
    0.25, 0.304087,
    0.25, 0.695913,
    0.25, 0.304087,
    0.75, 0.695913,
    0.75, 0.304087,
    0.25, 0.695913,
    0.25, 0.304087,
    0.75, 0.695913,
    0.75, 0.304087,
    0.25, 0.695913,
    0.25, 0.304087,
    0.75, 0.695913,
    0.25, 0.695913,
    0.75, 0.695913,
    0.25, 0.695913,
    0.75, 0.304087,
    0.25, 0.304087,
    0.75, 0.304087,
    0.25, 0.304087,
  ];

  expect(generatedTCoords).toHaveLength(expectedData.length);
  for (let i = 0; i < generatedTCoords.length; i++) {
    const val = Math.round(generatedTCoords[i] * 1000000) / 1000000;
    expect(val).toBe(expectedData[i]);
  }
});

it('Test vtkTextureMapToSphere TCoords of an odd number of points', () => {
  const sphere = vtkSphereSource.newInstance({
    thetaResolution: 5,
    phiResolution: 5,
  });
  const sphereTextureFilter = vtkTextureMapToSphere.newInstance();
  sphereTextureFilter.setInputConnection(sphere.getOutputPort());

  const tcoords = sphereTextureFilter
    .getOutputData()
    .getPointData()
    .getTCoords();
  expect(tcoords.getNumberOfTuples()).toBe(17);
  const [s, t] = tcoords.getTuple(16);
  expect(s).toBeCloseTo(0.4);
  expect(t).toBeCloseTo(0.75);
});
