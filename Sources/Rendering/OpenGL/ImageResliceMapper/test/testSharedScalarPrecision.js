import { afterEach, it, expect, vi } from 'vitest';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';

import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageCPRMapper from 'vtk.js/Sources/Rendering/Core/ImageCPRMapper';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkOpenGLTexture from 'vtk.js/Sources/Rendering/OpenGL/Texture';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkVolume from 'vtk.js/Sources/Rendering/Core/Volume';
import vtkVolumeMapper from 'vtk.js/Sources/Rendering/Core/VolumeMapper';
import vtkVolumeProperty from 'vtk.js/Sources/Rendering/Core/VolumeProperty';
import { getImageDataHash } from 'vtk.js/Sources/Rendering/OpenGL/RenderWindow/resourceSharingHelper';

// Half float stores 4097 as 4096, so the slice shows black instead of white
const exactValue = 4096;
const roundedValue = 4097;
const sideLen = 5;
const center = (sideLen - 1) / 2;
const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];

let gc = null;

// Runs even if the test fails or is skipped
afterEach(() => {
  gc?.releaseResources();
  gc = null;
  vi.restoreAllMocks();
});

function createImageData(value) {
  const values = new Int16Array(sideLen ** 3).fill(value);
  const imageData = vtkImageData.newInstance();
  imageData.setExtent(0, sideLen - 1, 0, sideLen - 1, 0, sideLen - 1);
  imageData
    .getPointData()
    .setScalars(vtkDataArray.newInstance({ numberOfComponents: 1, values }));
  return imageData;
}

// Puts a texture of the application with the given scalars where the mappers look
// for the scalars of the image
function registerTexture(
  view,
  imageData,
  dataArray,
  preferSizeOverAccuracy = true
) {
  const texture = vtkOpenGLTexture.newInstance();
  texture.setOpenGLRenderWindow(view);
  const [width, height, depth] = imageData.getDimensions();
  texture.create3DFilterableFromDataArray({
    width,
    height,
    depth,
    dataArray,
    preferSizeOverAccuracy,
  });
  const scalars = imageData.getPointData().getScalars();
  const hash = getImageDataHash(imageData, scalars);
  view.setGraphicsResourceForObject(scalars, texture, hash);
}

// Fully transparent, so the slice stays visible while the volume shares its
// scalar texture
function createVolume(imageData) {
  const mapper = gc.registerResource(vtkVolumeMapper.newInstance());
  mapper.setInputData(imageData);
  const volume = gc.registerResource(vtkVolume.newInstance());
  volume.setMapper(mapper);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(exactValue, 0);
  opacity.addPoint(roundedValue, 0);
  volume.getProperty().setScalarOpacity(0, opacity);
  volume.getProperty().setPreferSizeOverAccuracy(true);
  return volume;
}

// Black where it samples 4096 and white from 4097 on
function createOpaqueVolume(imageData) {
  const volume = createVolume(imageData);
  const property = volume.getProperty();
  property.setPreferSizeOverAccuracy(false);
  property.setInterpolationTypeToNearest();
  const color = gc.registerResource(vtkColorTransferFunction.newInstance());
  color.addRGBPoint(exactValue, 0, 0, 0);
  color.addRGBPoint(roundedValue, 1, 1, 1);
  property.setRGBTransferFunction(0, color);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(exactValue, 1);
  property.setScalarOpacity(0, opacity);
  return volume;
}

// White where the slice samples 4097, black where it samples 4096. Its mapper
// does not prefer size over accuracy.
function createSliceOfMapper(mapper) {
  const slice = gc.registerResource(vtkImageSlice.newInstance());
  slice.setMapper(gc.registerResource(mapper));
  const property = slice.getProperty();
  property.setInterpolationTypeToNearest();
  property.setColorWindow(1);
  property.setColorLevel(exactValue + 0.5);
  return slice;
}

function createSlice(imageData) {
  const mapper = vtkImageResliceMapper.newInstance();
  mapper.setInputData(imageData);
  mapper.setSlicePlane(
    vtkPlane.newInstance({
      origin: [center, center, center],
      normal: [0, 0, 1],
    })
  );
  return createSliceOfMapper(mapper);
}

function createCurvedSlice(imageData) {
  const centerline = gc.registerResource(vtkPolyData.newInstance());
  centerline
    .getPoints()
    .setData(Float32Array.of(center, center, 1, center, center, sideLen - 2));
  centerline.getLines().setData(Uint16Array.of(2, 0, 1));
  const mapper = vtkImageCPRMapper.newInstance();
  mapper.setInputData(imageData);
  mapper.setCenterlineData(centerline);
  mapper.setUseUniformOrientation(true);
  mapper.setWidth(sideLen - 1);
  return createSliceOfMapper(mapper);
}

function createScene(hiddenExtensions) {
  gc = testUtils.createGarbageCollector();
  const { renderer, renderWindow, view } = createTrackedRenderView(gc);
  const gl = view.getContext();
  const getExtension = gl.getExtension.bind(gl);
  vi.spyOn(gl, 'getExtension').mockImplementation((name) =>
    hiddenExtensions.includes(name) ? null : getExtension(name)
  );
  // Reads the center pixel in the same task, before the frame is presented
  const renderCenter = () => {
    renderWindow.render();
    expect(gl.getError()).toBe(gl.NO_ERROR);
    const [x, y] = view.getSize().map((size) => Math.floor(size / 2));
    return Array.from(view.getPixelData(x, y, x, y).slice(0, 3));
  };
  return { renderer, renderWindow, view, renderCenter };
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'keeps full precision for a slice sharing scalars with a volume preferring size',
  () => {
    // Without norm16, the volume gets half float
    const { renderer, renderWindow, renderCenter } = createScene([
      'EXT_texture_norm16',
    ]);
    const imageData = createImageData(roundedValue);
    // The volume's layer renders first, so the volume uploads the scalars
    // before the slice reads them
    renderer.addVolume(createVolume(imageData));
    const sliceRenderer = gc.registerResource(vtkRenderer.newInstance());
    sliceRenderer.setLayer(1);
    sliceRenderer.setPreserveColorBuffer(true);
    sliceRenderer.addActor(createSlice(imageData));
    renderWindow.setNumberOfLayers(2);
    renderWindow.addRenderer(sliceRenderer);
    renderer.resetCamera();
    sliceRenderer.resetCamera();
    expect(renderCenter()).toEqual(WHITE);
    expect(renderCenter()).toEqual(WHITE);

    // New scalars are uploaded once, at the exact storage the slice needs,
    // although the volume asks for them first
    const allocations = ['texStorage3D', 'texImage3D'].map((method) =>
      vi.spyOn(WebGL2RenderingContext.prototype, method)
    );
    imageData.getPointData().getScalars().modified();
    expect(renderCenter()).toEqual(WHITE);
    expect(
      allocations.reduce((count, spy) => count + spy.mock.calls.length, 0)
    ).toBe(1);
  }
);

it
  .skipIf(__VTK_TEST_NO_WEBGL__)
  .each([
    [['EXT_texture_norm16']],
    [['EXT_texture_norm16', 'OES_texture_float_linear']],
  ])(
  'stores streamed scalars exactly once their range leaves the exact half float range, without %s',
  (hiddenExtensions) => {
    const { renderer, renderWindow, renderCenter } =
      createScene(hiddenExtensions);
    const imageData = createImageData(0);
    const scalars = imageData.getPointData().getScalars();
    // Half float is exact for the first scalars, so the slice shares the
    // volume's half float texture
    const volume = createVolume(imageData);
    volume.getProperty().setInterpolationTypeToNearest();
    renderer.addVolume(volume);
    const slice = createSlice(imageData);
    const sliceRenderer = gc.registerResource(vtkRenderer.newInstance());
    sliceRenderer.setLayer(1);
    sliceRenderer.setPreserveColorBuffer(true);
    sliceRenderer.addActor(slice);
    renderWindow.setNumberOfLayers(2);
    renderWindow.addRenderer(sliceRenderer);
    renderer.resetCamera();
    sliceRenderer.resetCamera();
    expect(renderCenter()).toEqual(BLACK);

    // Streams the slice through the center at a value half float rounds
    const z = center;
    scalars
      .getData()
      .fill(roundedValue, z * sideLen ** 2, (z + 1) * sideLen ** 2);
    scalars.dataChange();
    slice
      .getProperty()
      .setUpdatedExtents([[0, sideLen - 1, 0, sideLen - 1, z, z]]);
    imageData.modified();
    expect(renderCenter()).toEqual(WHITE);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  [true, ['EXT_texture_norm16']],
  [false, ['EXT_texture_norm16']],
  [false, ['EXT_texture_norm16', 'OES_texture_float_linear']],
])(
  'draws and patches a half float texture that an application registers for its scalars, preferring size: %s, without %s',
  (prefersSize, hiddenExtensions) => {
    const { renderer, view, renderCenter } = createScene(hiddenExtensions);
    const imageData = createImageData(exactValue);
    const scalars = imageData.getPointData().getScalars();
    // The application streams into its texture and leaves the scalars behind
    const streamed = createImageData(exactValue + 4);
    registerTexture(view, imageData, streamed.getPointData().getScalars());
    const slice = createSlice(imageData);
    slice.getMapper().setPreferSizeOverAccuracy(prefersSize);
    renderer.addActor(slice);
    renderer.resetCamera();
    expect(renderCenter()).toEqual(WHITE);

    // The extents hold a corner, and the pixel is in the center
    scalars.dataChange();
    slice.getProperty().setUpdatedExtents([[0, 0, 0, 0, 0, 0]]);
    expect(renderCenter()).toEqual(WHITE);
    slice.getProperty().setUpdatedExtents([[0, 4, 0, 4, 0, 4]]);
    expect(renderCenter()).toEqual(BLACK);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'draws new scalars of another data type than the texture that an application registered',
  () => {
    const { renderer, view, renderCenter } = createScene([]);
    const imageData = createImageData(0);
    const scalars = imageData.getPointData().getScalars();
    scalars.setData(new Uint8Array(sideLen ** 3));
    registerTexture(view, imageData, scalars);
    const slice = createSlice(imageData);
    renderer.addActor(slice);
    renderer.resetCamera();
    expect(renderCenter()).toEqual(BLACK);

    scalars.setData(new Int16Array(sideLen ** 3).fill(roundedValue));
    slice.getProperty().setUpdatedExtents([imageData.getExtent()]);
    expect(renderCenter()).toEqual(WHITE);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  ['slice', createSlice],
  ['curved slice', createCurvedSlice],
  ['volume', createOpaqueVolume],
])(
  'draws a texture that an application registers after the first frame of a %s, when the device cannot filter exact storage',
  (_, createProp) => {
    const { renderer, view, renderCenter } = createScene([
      'EXT_texture_norm16',
      'OES_texture_float_linear',
    ]);
    const imageData = createImageData(exactValue);
    renderer.addViewProp(createProp(imageData));
    renderer.resetCamera();
    expect(renderCenter()).toEqual(BLACK);

    // Half float stores this value exactly
    const streamed = createImageData(exactValue + 4);
    registerTexture(view, imageData, streamed.getPointData().getScalars());
    expect(renderCenter()).toEqual(WHITE);
    expect(renderCenter()).toEqual(WHITE);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  ['the data type', 'an application registered', [], Uint8Array, 1],
  ['the number of components', 'an application registered', [], Int16Array, 2],
  [
    'the number of components',
    'the slice made',
    ['EXT_texture_norm16', 'OES_texture_float_linear'],
    Int16Array,
    2,
  ],
])(
  'keeps exact values when %s changes with extents that a slice preferring size draws first, with a texture that %s',
  (_, maker, hiddenExtensions, FirstArray, numberOfComponents) => {
    const { renderer, renderWindow, view, renderCenter } =
      createScene(hiddenExtensions);
    const imageData = createImageData(0);
    const scalars = imageData.getPointData().getScalars();
    scalars.setData(new FirstArray(sideLen ** 3).fill(roundedValue));
    if (maker === 'an application registered') {
      registerTexture(view, imageData, scalars, false);
    }
    const [small, accurate] = [true, false].map((prefersSize) => {
      const slice = createSlice(imageData);
      slice.getMapper().setPreferSizeOverAccuracy(prefersSize);
      return slice;
    });
    renderer.addActor(small);
    const topRenderer = gc.registerResource(
      vtkRenderer.newInstance({ layer: 1, preserveColorBuffer: true })
    );
    topRenderer.addActor(accurate);
    renderWindow.setNumberOfLayers(2);
    renderWindow.addRenderer(topRenderer);
    renderer.resetCamera();
    topRenderer.resetCamera();
    renderCenter();

    scalars.setData(
      new Int16Array(sideLen ** 3 * numberOfComponents).fill(roundedValue),
      numberOfComponents
    );
    [small, accurate].forEach((slice) =>
      slice.getProperty().setUpdatedExtents([imageData.getExtent()])
    );
    expect(renderCenter()).toEqual(WHITE);
    expect(renderCenter()).toEqual(WHITE);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'filters a slice preferring size once its scalars change from bytes to floats beyond the half float range',
  () => {
    const { renderer, renderCenter } = createScene([
      'EXT_texture_norm16',
      'OES_texture_float_linear',
    ]);
    const imageData = createImageData(0);
    const scalars = imageData.getPointData().getScalars();
    scalars.setData(new Uint8Array(sideLen ** 3));
    const slice = createSlice(imageData);
    slice.getMapper().setPreferSizeOverAccuracy(true);
    // A quarter of the way to the layer above
    slice
      .getMapper()
      .getSlicePlane()
      .setOrigin(center, center, center + 0.25);
    slice.getProperty().setInterpolationTypeToLinear();
    slice.getProperty().setColorLevel(5e3);
    renderer.addActor(slice);
    renderer.resetCamera();
    expect(renderCenter()).toEqual(BLACK);

    const values = new Float32Array(sideLen ** 3);
    values.fill(1e5, (center + 1) * sideLen ** 2);
    scalars.setData(values);
    expect(renderCenter()).toEqual(WHITE);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'takes the same memory for a volume preferring size once its scalars are back at their data type',
  () => {
    const { renderer, view, renderCenter } = createScene([
      'EXT_texture_norm16',
    ]);
    const imageData = createImageData(roundedValue);
    renderer.addVolume(createVolume(imageData));
    renderer.resetCamera();
    renderCenter();
    const memory = view.getGraphicsMemoryInfo();

    const scalars = imageData.getPointData().getScalars();
    const values = scalars.getData();
    scalars.setData(new Uint8Array(values.length));
    renderCenter();
    expect(view.getGraphicsMemoryInfo()).toBeLessThan(memory);
    scalars.setData(values);
    renderCenter();
    expect(view.getGraphicsMemoryInfo()).toBe(memory);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'keeps one filterable texture when the device cannot filter exact storage',
  () => {
    const { renderer, renderWindow, renderCenter } = createScene([
      'EXT_texture_norm16',
      'OES_texture_float_linear',
    ]);
    const imageData = createImageData(roundedValue);
    renderer.addVolume(createVolume(imageData));
    const slice = createSlice(imageData);
    slice.getProperty().setInterpolationTypeToLinear();
    const sliceRenderer = gc.registerResource(vtkRenderer.newInstance());
    sliceRenderer.setLayer(1);
    sliceRenderer.setPreserveColorBuffer(true);
    sliceRenderer.addActor(slice);
    renderWindow.setNumberOfLayers(2);
    renderWindow.addRenderer(sliceRenderer);
    renderer.resetCamera();
    sliceRenderer.resetCamera();
    // Half float is the most accurate storage this device filters, so the
    // slice samples 4097 rounded to 4096, and new scalars are uploaded once
    expect(renderCenter()).toEqual(BLACK);
    const allocations = ['texStorage3D', 'texImage3D'].map((method) =>
      vi.spyOn(WebGL2RenderingContext.prototype, method)
    );
    imageData.getPointData().getScalars().modified();
    expect(renderCenter()).toEqual(BLACK);
    expect(
      allocations.reduce((count, spy) => count + spy.mock.calls.length, 0)
    ).toBe(1);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'shares an exact texture between nearest slices beside a volume when the device cannot filter exact storage',
  () => {
    const { renderer, renderWindow, view, renderCenter } = createScene([
      'EXT_texture_norm16',
      'OES_texture_float_linear',
    ]);
    const imageData = createImageData(roundedValue);
    renderer.addVolume(createVolume(imageData));
    renderer.resetCamera();
    renderCenter();
    const memoryOfVolume = view.getGraphicsMemoryInfo();

    renderWindow.setNumberOfLayers(3);
    const sliceRenderers = [1, 2].map((layer) => {
      const sliceRenderer = gc.registerResource(
        vtkRenderer.newInstance({ layer, preserveColorBuffer: true })
      );
      sliceRenderer.addActor(createSlice(imageData));
      sliceRenderer.resetCamera();
      renderWindow.addRenderer(sliceRenderer);
      return sliceRenderer;
    });
    expect(renderCenter()).toEqual(WHITE);

    // New scalars are uploaded once for the volume and once for the slices
    const allocations = ['texStorage3D', 'texImage3D'].map((method) =>
      vi.spyOn(WebGL2RenderingContext.prototype, method)
    );
    const countAllocations = () =>
      allocations.reduce((count, spy) => count + spy.mock.calls.length, 0);
    imageData.getPointData().getScalars().modified();
    expect(renderCenter()).toEqual(WHITE);
    expect(countAllocations()).toBe(2);
    // Views that are drawn in turn keep both
    [renderer, ...sliceRenderers].forEach((drawn, i, renderers) => {
      renderers.forEach((other) => other.setDraw(other === drawn));
      renderCenter();
    });
    expect(countAllocations()).toBe(2);

    // The texture of the slices goes with the last of them
    sliceRenderers.forEach((sliceRenderer) => {
      sliceRenderer.setDraw(true);
      sliceRenderer.removeAllViewProps();
    });
    renderCenter();
    expect(view.getGraphicsMemoryInfo()).toBe(memoryOfVolume);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  ['modified', (scalars) => scalars.dataChange()],
  ['unmodified', () => {}],
])(
  'updates the filtered and the exact texture of %s scalars with the extents of one slice',
  (_, change) => {
    const { renderer, renderWindow, renderCenter } = createScene([
      'EXT_texture_norm16',
      'OES_texture_float_linear',
    ]);
    const imageData = createImageData(exactValue);
    // Half float stores this value exactly
    const nextValue = exactValue + 4;
    const slice = createSlice(imageData);
    renderer.addActor(slice);
    const volume = createVolume(imageData);
    const color = gc.registerResource(vtkColorTransferFunction.newInstance());
    color.addRGBPoint(exactValue, 0, 0, 0);
    color.addRGBPoint(nextValue, 1, 1, 1);
    const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
    opacity.addPoint(exactValue, 1);
    opacity.addPoint(nextValue, 1);
    volume.getProperty().setRGBTransferFunction(0, color);
    volume.getProperty().setScalarOpacity(0, opacity);
    const volumeRenderer = gc.registerResource(
      vtkRenderer.newInstance({ layer: 1, preserveColorBuffer: true })
    );
    volumeRenderer.addVolume(volume);
    renderWindow.setNumberOfLayers(2);
    renderWindow.addRenderer(volumeRenderer);
    renderer.resetCamera();
    volumeRenderer.resetCamera();
    // The opaque volume hides the slice
    const renderBoth = () => {
      const top = renderCenter();
      volume.setVisibility(false);
      const below = renderCenter();
      volume.setVisibility(true);
      return [top, below];
    };
    expect(renderBoth()).toEqual([BLACK, BLACK]);

    const allocations = ['texStorage3D', 'texImage3D'].map((method) =>
      vi.spyOn(WebGL2RenderingContext.prototype, method)
    );
    const scalars = imageData.getPointData().getScalars();
    scalars.getData().fill(nextValue);
    change(scalars);
    const last = sideLen - 1;
    slice.getProperty().setUpdatedExtents([[0, last, 0, last, 0, last]]);
    imageData.modified();
    expect(renderBoth()).toEqual([WHITE, WHITE]);
    expect(
      allocations.reduce((count, spy) => count + spy.mock.calls.length, 0)
    ).toBe(0);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  ['nearest', 'linear', 'hidden'],
  ['linear', 'nearest', 'hidden'],
  ['nearest', 'linear', 'removed'],
  ['linear', 'nearest', 'removed'],
])(
  'draws all new scalars in a hidden %s slice after extents that follow a change drawn by a %s slice, now %s',
  (hiddenInterpolation, drawnInterpolation, state) => {
    const { renderer, renderCenter } = createScene([
      'EXT_texture_norm16',
      'OES_texture_float_linear',
    ]);
    const imageData = createImageData(exactValue);
    const [hidden, drawn] = [hiddenInterpolation, drawnInterpolation].map(
      (interpolation) => {
        const slice = createSlice(imageData);
        if (interpolation === 'linear') {
          slice.getProperty().setInterpolationTypeToLinear();
        }
        renderer.addActor(slice);
        return slice;
      }
    );
    renderer.resetCamera();
    expect(renderCenter()).toEqual(BLACK);

    // Half float stores the new value exactly
    const scalars = imageData.getPointData().getScalars();
    scalars.getData().fill(exactValue + 4);
    scalars.dataChange();
    hidden.setVisibility(false);
    expect(renderCenter()).toEqual(WHITE);

    // The extents hold a corner, and the pixel is in the center
    scalars.getData()[0] = exactValue;
    scalars.dataChange();
    [hidden, drawn].forEach((slice) => {
      slice.getProperty().setUpdatedExtents([[0, 0, 0, 0, 0, 0]]);
    });
    hidden.setVisibility(true);
    if (state === 'hidden') {
      drawn.setVisibility(false);
    } else {
      renderer.removeActor(drawn);
    }
    expect(renderCenter()).toEqual(WHITE);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  ['nearest', 'linear'],
  ['linear', 'nearest'],
])(
  'draws all scalars that return to a data type with extents, when a %s slice missed the type between and a %s slice drew it',
  (...interpolations) => {
    const { renderer, renderCenter } = createScene([
      'EXT_texture_norm16',
      'OES_texture_float_linear',
    ]);
    const imageData = createImageData(exactValue);
    const setScalars = (ArrayType, corner, value) => {
      const values = new ArrayType(sideLen ** 3).fill(value);
      values[0] = corner;
      imageData.getPointData().getScalars().setData(values);
    };
    // Half float rounds the corner, so each slice has a texture of its own
    setScalars(Int16Array, roundedValue, exactValue);
    const slices = interpolations.map((interpolation) => {
      const slice = createSlice(imageData);
      if (interpolation === 'linear') {
        slice.getProperty().setInterpolationTypeToLinear();
      }
      renderer.addActor(slice);
      return slice;
    });
    renderer.resetCamera();
    expect(renderCenter()).toEqual(BLACK);

    slices[0].setVisibility(false);
    setScalars(Float32Array, roundedValue, exactValue + 4);
    expect(renderCenter()).toEqual(WHITE);

    // The extents hold the corner, and the pixel is in the center
    setScalars(Int16Array, exactValue, exactValue + 4);
    slices.forEach((slice) => {
      slice.getProperty().setUpdatedExtents([[0, 0, 0, 0, 0, 0]]);
    });
    slices.forEach((shown) => {
      slices.forEach((slice) => slice.setVisibility(slice === shown));
      expect(renderCenter()).toEqual(WHITE);
    });
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'filters a linear slice again once extents bring the scalars into the half float range',
  () => {
    const { renderer, renderCenter } = createScene([
      'EXT_texture_norm16',
      'OES_texture_float_linear',
    ]);
    // The layer above the center differs, and the last one is beyond the range
    const layerSize = sideLen ** 2;
    const values = new Float32Array(sideLen ** 3);
    values.fill(4e4, (center + 1) * layerSize, (center + 2) * layerSize);
    values.fill(1e5, (sideLen - 1) * layerSize);
    const scalars = vtkDataArray.newInstance({ numberOfComponents: 1, values });
    const imageData = createImageData(0);
    imageData.getPointData().setScalars(scalars);
    const slice = createSlice(imageData);
    // A quarter of the way to the layer above
    slice
      .getMapper()
      .getSlicePlane()
      .setOrigin(center, center, center + 0.25);
    slice.getProperty().setInterpolationTypeToLinear();
    slice.getProperty().setColorLevel(5e3);
    renderer.addActor(slice);
    renderer.resetCamera();
    allowLogs('warn', /cannot filter the texture format/);
    expect(renderCenter()).toEqual(BLACK);

    values.fill(0, (sideLen - 1) * layerSize);
    scalars.dataChange();
    const last = sideLen - 1;
    slice.getProperty().setUpdatedExtents([[0, last, 0, last, last, last]]);
    expect(renderCenter()).toEqual(WHITE);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'keeps values beyond the half float range for a linear slice drawn after one that prefers size',
  () => {
    const { renderer, renderCenter } = createScene([
      'EXT_texture_norm16',
      'OES_texture_float_linear',
    ]);
    const imageData = createImageData(0);
    const values = new Float32Array(sideLen ** 3).fill(1e5);
    imageData
      .getPointData()
      .setScalars(vtkDataArray.newInstance({ numberOfComponents: 1, values }));
    const [small, accurate] = [true, false].map((preferSizeOverAccuracy) => {
      const slice = createSlice(imageData);
      slice.getMapper().setPreferSizeOverAccuracy(preferSizeOverAccuracy);
      slice.getProperty().setInterpolationTypeToLinear();
      slice.getProperty().setColorWindow(1000);
      slice.getProperty().setColorLevel(8e4);
      renderer.addActor(slice);
      return slice;
    });
    renderer.resetCamera();
    accurate.setVisibility(false);
    // Half float ends at 65504
    expect(renderCenter()).toEqual(BLACK);

    accurate.setVisibility(true);
    small.setVisibility(false);
    allowLogs('warn', /cannot filter the texture format/);
    expect(renderCenter()).toEqual(WHITE);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'draws a volume with two inputs on one array that differ in their preference',
  () => {
    const { renderer, renderCenter } = createScene(['EXT_texture_norm16']);
    const imageData = createImageData(roundedValue);
    // The first property prefers size, so the second input replaces the half
    // float texture of the first
    const volume = createVolume(imageData);
    volume.getMapper().addInputData(imageData);
    const accurate = gc.registerResource(vtkVolumeProperty.newInstance());
    volume.setProperty(1, accurate);
    const color = gc.registerResource(vtkColorTransferFunction.newInstance());
    color.addRGBPoint(exactValue, 0, 0, 0);
    color.addRGBPoint(roundedValue, 1, 1, 1);
    const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
    opacity.addPoint(exactValue, 1);
    opacity.addPoint(roundedValue, 1);
    const property = volume.getProperty();
    [0, 1].forEach((input) => {
      property.setRGBTransferFunction(input, color);
      property.setScalarOpacity(input, opacity);
      property.setComponentWeight(input, 0.5);
    });
    renderer.addVolume(volume);
    renderer.resetCamera();
    expect(renderCenter()).toEqual(WHITE);
  }
);
