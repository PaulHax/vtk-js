import { it, expect } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import testUtils, {
  countChangedPixels,
} from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkActor2D from 'vtk.js/Sources/Rendering/Core/Actor2D';
import vtkCellArray from 'vtk.js/Sources/Common/Core/CellArray';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkGlyph3DMapper from 'vtk.js/Sources/Rendering/Core/Glyph3DMapper';
import vtkImageCPRMapper from 'vtk.js/Sources/Rendering/Core/ImageCPRMapper';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageMapper from 'vtk.js/Sources/Rendering/Core/ImageMapper';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkMapper2D from 'vtk.js/Sources/Rendering/Core/Mapper2D';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';
import vtkVolume from 'vtk.js/Sources/Rendering/Core/Volume';
import vtkVolumeMapper from 'vtk.js/Sources/Rendering/Core/VolumeMapper';

// Hands out one of its outputs, as a reader does that keeps its time steps.
const newStepSource = macro.newInstance((publicAPI, model, initialValues) => {
  Object.assign(model, initialValues);
  macro.obj(publicAPI, model);
  macro.algo(publicAPI, model, 0, 1);
  macro.setGet(publicAPI, model, ['step']);
  publicAPI.requestData = (inData, outData) => {
    outData[0] = model.outputs[model.step];
  };
}, 'StepSource');

function createPolyLine(coordinates) {
  const count = coordinates.length / 3;
  const line = vtkPolyData.newInstance();
  line.getPoints().setData(Float32Array.from(coordinates), 3);
  line.setLines(
    vtkCellArray.newInstance({
      values: Uint32Array.from([count, ...Array(count).keys()]),
    })
  );
  return line;
}

function createImage(numberOfComponents, step) {
  const image = vtkImageData.newInstance({ spacing: [0.1, 0.1, 0.1] });
  image.setDimensions(8, 8, 8);
  image.getPointData().setScalars(
    vtkDataArray.newInstance({
      numberOfComponents,
      values: Uint8Array.from(
        { length: 512 * numberOfComponents },
        (_, i) => (i * step) % 256
      ),
    })
  );
  return image;
}

const createSquare = (size) =>
  vtkPlaneSource
    .newInstance({ point1: [size, 0, 0], point2: [0, size, 0] })
    .getOutputData();

// A sphere has normals and a cone has none, so that they need two shaders.
const createMeshes = () => [
  vtkSphereSource.newInstance().getOutputData(),
  vtkConeSource.newInstance().getOutputData(),
];
const createSlices = () => [createImage(1, 29), createImage(3, 31)];
const createVolumes = () => [createImage(1, 29), createImage(1, 31)];
// Two images that differ only in their place and share their scalars.
const createMovedImages = () => {
  const [image, moved] = createVolumes();
  moved.setOrigin(0.2, 0.1, 0);
  moved.getPointData().setScalars(image.getPointData().getScalars());
  return [image, moved];
};

const PROPS = {
  'a mesh': [vtkActor, vtkMapper, createMeshes],
  'a mesh on the overlay': [
    vtkActor2D,
    vtkMapper2D,
    () => [createSquare(40), createSquare(80)],
  ],
  glyphs: [
    vtkActor,
    vtkGlyph3DMapper,
    createMeshes,
    (mapper, port) => {
      mapper.setInputData(createPolyLine([0, 0, 0, 0.5, 0.5, 0]), 0);
      mapper.setInputConnection(port, 1);
    },
  ],
  'a slice': [vtkImageSlice, vtkImageMapper, createSlices],
  'a curved slice': [
    vtkImageSlice,
    vtkImageCPRMapper,
    createSlices,
    (mapper, port) => {
      mapper.setInputConnection(port, 0);
      mapper.setCenterlineData(createPolyLine([0.3, 0.3, 0, 0.3, 0.3, 0.7]));
      mapper.setUseUniformOrientation(true);
      mapper.setWidth(0.6);
    },
  ],
  'an image on a slice polygon': [
    vtkImageSlice,
    vtkImageResliceMapper,
    createMovedImages,
    (mapper, port) => {
      mapper.setInputConnection(port);
      mapper.setSlicePolyData(createSquare(0.7));
    },
  ],
  'the second image of a slice': [
    vtkImageSlice,
    vtkImageResliceMapper,
    createMovedImages,
    (mapper, port) => {
      mapper.setInputData(createImage(1, 37));
      mapper.addInputConnection(port);
      mapper.setSlicePlane(
        vtkPlane.newInstance({ origin: [0.35, 0.35, 0.35], normal: [0, 0, 1] })
      );
    },
  ],
  'a volume': [vtkVolume, vtkVolumeMapper, createVolumes],
};

// draw() renders a step and returns the picture, prepare() uploads its geometry
// without a frame.
function createScene(gc, { Prop, Mapper, outputs, connect }) {
  const source = gc.registerResource(newStepSource({ outputs, step: 0 }));
  const mapper = gc.registerResource(Mapper.newInstance());
  if (connect) {
    connect(mapper, source.getOutputPort());
  } else {
    mapper.setInputConnection(source.getOutputPort());
  }
  const prop = gc.registerResource(Prop.newInstance());
  prop.setMapper(mapper);
  const { renderer, renderWindow, view } = createTrackedRenderView(gc);
  renderer.addViewProp(prop);
  renderer.resetCamera([-1, 1, -1, 1, -1, 1]);
  return {
    prepare(step) {
      source.setStep(step);
      view.preparePolygonalGeometry(renderer, prop);
    },
    draw(step) {
      source.setStep(step);
      renderWindow.render();
      const gl = view.getContext();
      const [width, height] = view.getSize();
      const picture = new ImageData(width, height);
      const pixels = new Uint8Array(picture.data.buffer);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return picture;
    },
  };
}

it.skipIf(__VTK_TEST_NO_WEBGL__).each(Object.entries(PROPS))(
  'draws %s from an input that is older than the last frame',
  (name, [Prop, Mapper, createOutputs, connect]) => {
    const gc = testUtils.createGarbageCollector();
    const content = { Prop, Mapper, outputs: createOutputs(), connect };
    const expected = [0, 1].map((step) => createScene(gc, content).draw(step));
    expect(countChangedPixels(...expected)).toBeGreaterThan(100);

    const { draw } = createScene(gc, content);
    [0, 1, 0].forEach((step) => {
      expect(countChangedPixels(draw(step), expected[step])).toBe(0);
    });
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each(['a mesh', 'glyphs'])(
  'draws %s from an older input that was prepared after the last frame',
  (name) => {
    const gc = testUtils.createGarbageCollector();
    const [Prop, Mapper, createOutputs, connect] = PROPS[name];
    const { draw, prepare } = createScene(gc, {
      Prop,
      Mapper,
      outputs: createOutputs(),
      connect,
    });
    const expected = draw(0);
    expect(countChangedPixels(draw(1), expected)).toBeGreaterThan(100);

    prepare(0);
    expect(countChangedPixels(draw(0), expected)).toBe(0);
    gc.releaseResources();
  }
);
