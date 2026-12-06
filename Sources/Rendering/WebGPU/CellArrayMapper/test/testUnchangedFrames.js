import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPoints from 'vtk.js/Sources/Common/Core/Points';
import vtkCubeSource from 'vtk.js/Sources/Filters/Sources/CubeSource';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkLight from 'vtk.js/Sources/Rendering/Core/Light';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkProperty from 'vtk.js/Sources/Rendering/Core/Property';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import {
  isVerifyingChanges,
  setVerifyChanges,
} from 'vtk.js/Sources/Rendering/WebGPU/Helpers/ChangeWatcher';
import vtkWebGPUStorageBuffer from 'vtk.js/Sources/Rendering/WebGPU/StorageBuffer';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 32;

const RED = [255, 0, 0];
const GREEN = [0, 255, 0];
const BLUE = [0, 0, 255];
const YELLOW = [255, 255, 0];
const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];
const BACKGROUND = BLUE;

// A 4 x 4 image of vertical stripes, one per color
function imageOf(colors) {
  const image = new ImageData(4, 4);
  for (let i = 0; i < 16; i++) {
    const rgb = colors[Math.floor(((i % 4) * colors.length) / 4)];
    image.data.set([...rgb, 255], 4 * i);
  }
  return image;
}

function solidImage(rgb) {
  return imageOf([rgb]);
}

function createPlane(gc, offset = 0) {
  const source = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-2 + offset, -2, 0],
      point1: [2 + offset, -2, 0],
      point2: [-2 + offset, 2, 0],
    })
  );
  source.update();
  return source.getOutputData();
}

function createTexture(gc, image, interpolate = false) {
  const texture = gc.registerResource(vtkTexture.newInstance());
  texture.setInterpolate(interpolate);
  texture.setJsImageData(image);
  return texture;
}

// A 4 x 4 plane at the origin in front of a parallel camera on a blue
// background, drawn unlit, with a function that renders a frame and returns
// the RGB at a point of the view given in fractions of its width and height.
async function createScene(gc, { texture = true, polyData: input } = {}) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(
    vtkRenderer.newInstance({ background: [0, 0, 1] })
  );
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  await new Promise((resolve) => {
    const ready = view.onInitialized(() => {
      ready.unsubscribe();
      resolve();
    });
    view.initialize();
  });

  const polyData = input ?? createPlane(gc);
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputData(polyData);
  mapper.setStatic(true);
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  let tex = null;
  if (texture) {
    tex = createTexture(gc, solidImage(RED));
    actor.addTexture(tex);
  } else {
    actor.getProperty().setColor(1, 0, 0);
  }
  renderer.addActor(actor);

  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(1);
  camera.setFocalPoint(0, 0, 0);
  camera.setPosition(0, 0, 4);
  camera.setClippingRange(1, 8);

  const renderImage = async () => {
    const image = view.captureNextImage();
    renderWindow.render();
    return testUtils.getImageDataFromURI(await image);
  };
  const rgbAt = async (fx = 0.5, fy = 0.5) => {
    const { data, width, height } = await renderImage();
    const x = Math.floor(fx * width);
    const y = Math.floor(fy * height);
    const at = (y * width + x) * 4;
    return Array.from(data.subarray(at, at + 3));
  };
  return {
    gc,
    view,
    renderWindow,
    renderer,
    camera,
    polyData,
    mapper,
    actor,
    texture: tex,
    renderImage,
    rgbAt,
  };
}

function expectRGB(actual, expected, tolerance = 4) {
  expected.forEach((channel, i) => {
    expect(
      Math.abs(actual[i] - channel),
      `${actual} expected ${expected}`
    ).toBeLessThanOrEqual(tolerance);
  });
}

// Three frames in a row: a change shows in the first frame after it and
// the frames after that draw the same.
async function expectFrames(scene, expected, tolerance = 4) {
  for (let i = 0; i < 3; i++) {
    expectRGB(await scene.rgbAt(), expected, tolerance);
  }
}

async function withScene(options, body) {
  const gc = testUtils.createGarbageCollector();
  try {
    await body(await createScene(gc, options));
  } finally {
    gc.releaseResources();
  }
}

function fill(array, tuple) {
  const values = array.getData();
  for (let i = 0; i < values.length; i += tuple.length) {
    values.set(tuple, i);
  }
  array.modified();
}

const webgpuIt = it.skipIf(!__VTK_TEST_WEBGPU__);

webgpuIt(
  'WebGPU meshes draw the same after frames without changes, and follow texture, geometry and visibility changes',
  async () => {
    await withScene({}, async (scene) => {
      await expectFrames(scene, RED);

      // New texture content
      scene.texture.setJsImageData(solidImage(GREEN));
      await expectFrames(scene, GREEN);

      // New texture content of another size
      const large = new ImageData(8, 8);
      for (let i = 0; i < 64; i++) {
        large.data.set([...WHITE, 255], 4 * i);
      }
      scene.texture.setJsImageData(large);
      await expectFrames(scene, WHITE);
      scene.texture.setJsImageData(solidImage(GREEN));
      await expectFrames(scene, GREEN);

      // Points edited in place move the plane away from the center.
      const points = scene.polyData.getPoints();
      const values = points.getData();
      for (let i = 0; i < values.length; i += 3) {
        values[i] += 10;
      }
      points.modified();
      await expectFrames(scene, BACKGROUND);
      for (let i = 0; i < values.length; i += 3) {
        values[i] -= 10;
      }
      points.modified();
      await expectFrames(scene, GREEN);

      // Changes made while the actor is hidden show once it is visible.
      scene.actor.setVisibility(false);
      await expectFrames(scene, BACKGROUND);
      scene.texture.setJsImageData(solidImage(YELLOW));
      await expectFrames(scene, BACKGROUND);
      scene.actor.setVisibility(true);
      await expectFrames(scene, YELLOW);
    });
  }
);

webgpuIt(
  'WebGPU meshes follow in-place edits and replacements of normals, texture coordinates and scalars',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      const pointData = scene.polyData.getPointData();
      const property = scene.actor.getProperty();
      property.setColor(1, 1, 1);
      property.setAmbient(0);
      property.setDiffuse(1);
      property.setSpecular(0);
      await expectFrames(scene, WHITE);

      // Normals only matter with lighting: a headlight on a normal that is
      // perpendicular to the view gives black.
      fill(pointData.getNormals(), [1, 0, 0]);
      await expectFrames(scene, WHITE);
      property.setLighting(true);
      await expectFrames(scene, BLACK, 60);
      fill(pointData.getNormals(), [0, 0, 1]);
      await expectFrames(scene, WHITE, 60);
      const count = scene.polyData.getPoints().getNumberOfPoints();
      const sideways = new Float32Array(3 * count);
      for (let i = 0; i < count; i++) {
        sideways[3 * i] = 1;
      }
      pointData.setNormals(
        vtkDataArray.newInstance({
          name: 'Normals',
          numberOfComponents: 3,
          values: sideways,
        })
      );
      await expectFrames(scene, BLACK, 60);
      property.setLighting(false);
      await expectFrames(scene, WHITE);

      // Texture coordinates pick the left or right texel of a 2 x 1 texture.
      const texture = createTexture(scene.gc, imageOf([RED, GREEN]), false);
      scene.actor.addTexture(texture);
      fill(pointData.getTCoords(), [0.25, 0.5]);
      await expectFrames(scene, RED);
      fill(pointData.getTCoords(), [0.75, 0.5]);
      await expectFrames(scene, GREEN);
      pointData.setTCoords(
        vtkDataArray.newInstance({
          name: 'TCoords',
          numberOfComponents: 2,
          values: new Float32Array(2 * count).fill(0.25),
        })
      );
      await expectFrames(scene, RED);
      scene.actor.removeAllTextures();
      await expectFrames(scene, WHITE);

      // Point scalars as direct RGB colors
      const scalars = vtkDataArray.newInstance({
        name: 'Colors',
        numberOfComponents: 3,
        values: new Uint8Array(3 * count),
      });
      fill(scalars, RED);
      pointData.setScalars(scalars);
      await expectFrames(scene, RED);
      fill(scalars, GREEN);
      await expectFrames(scene, GREEN);
      const yellow = vtkDataArray.newInstance({
        name: 'Colors',
        numberOfComponents: 3,
        values: new Uint8Array(3 * count),
      });
      fill(yellow, YELLOW);
      pointData.setScalars(yellow);
      await expectFrames(scene, YELLOW);
      scene.mapper.setScalarVisibility(false);
      await expectFrames(scene, WHITE);
      scene.mapper.setScalarVisibility(true);
      await expectFrames(scene, YELLOW);
    });
  }
);

webgpuIt(
  'WebGPU meshes follow replaced points, inputs and textures',
  async () => {
    await withScene({}, async (scene) => {
      await expectFrames(scene, RED);

      // A new points array of the same size, then a new points object
      const points = scene.polyData.getPoints();
      const original = points.getData();
      const moved = original.slice();
      for (let i = 0; i < moved.length; i += 3) {
        moved[i] += 10;
      }
      points.setData(moved, 3);
      await expectFrames(scene, BACKGROUND);
      points.setData(original.slice(), 3);
      await expectFrames(scene, RED);
      const otherPoints = vtkPoints.newInstance();
      otherPoints.setData(moved.slice(), 3);
      scene.polyData.setPoints(otherPoints);
      await expectFrames(scene, BACKGROUND);
      scene.polyData.setPoints(points);
      await expectFrames(scene, RED);

      // A new input on the mapper
      scene.mapper.setInputData(createPlane(scene.gc, 10));
      await expectFrames(scene, BACKGROUND);
      scene.mapper.setInputData(scene.polyData);
      await expectFrames(scene, RED);

      // A new texture
      scene.actor.removeAllTextures();
      scene.actor.addTexture(createTexture(scene.gc, solidImage(GREEN)));
      await expectFrames(scene, GREEN);
      scene.actor.removeAllTextures();
      scene.actor.addTexture(scene.texture);
      await expectFrames(scene, RED);
    });
  }
);

webgpuIt(
  'WebGPU meshes follow property, transform and visibility changes',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      const property = scene.actor.getProperty();
      await expectFrames(scene, RED);

      property.setColor(0, 1, 0);
      await expectFrames(scene, GREEN);

      property.setOpacity(0);
      await expectFrames(scene, BACKGROUND);
      property.setOpacity(1);
      await expectFrames(scene, GREEN);

      // A 1 x 1 plane as wireframe or points leaves its center empty.
      property.setRepresentationToWireframe();
      await expectFrames(scene, BACKGROUND);
      property.setRepresentationToPoints();
      await expectFrames(scene, BACKGROUND);
      property.setRepresentationToSurface();
      await expectFrames(scene, GREEN);

      // A new property object
      const yellowProperty = vtkProperty.newInstance();
      yellowProperty.setLighting(false);
      yellowProperty.setColor(1, 1, 0);
      scene.actor.setProperty(yellowProperty);
      await expectFrames(scene, YELLOW);
      scene.actor.setProperty(property);
      await expectFrames(scene, GREEN);

      // Actor transform
      scene.actor.setPosition(10, 0, 0);
      await expectFrames(scene, BACKGROUND);
      scene.actor.setPosition(0, 0, 0);
      await expectFrames(scene, GREEN);
      scene.actor.setScale(0.1, 0.1, 1);
      expectRGB(await scene.rgbAt(0.2, 0.5), BACKGROUND);
      expectRGB(await scene.rgbAt(), GREEN);
      scene.actor.setScale(1, 1, 1);
      expectRGB(await scene.rgbAt(0.2, 0.5), GREEN);

      // Visibility toggles
      for (let i = 0; i < 3; i++) {
        scene.actor.setVisibility(false);
        await expectFrames(scene, BACKGROUND);
        scene.actor.setVisibility(true);
        await expectFrames(scene, GREEN);
      }

      // Changes made while hidden
      const hiddenChanges = [
        [() => property.setColor(1, 1, 0), YELLOW],
        [() => scene.actor.setPosition(10, 0, 0), BACKGROUND],
        [() => scene.actor.setPosition(0, 0, 0), YELLOW],
        [
          () => scene.mapper.setInputData(createPlane(scene.gc, 10)),
          BACKGROUND,
        ],
        [() => scene.mapper.setInputData(scene.polyData), YELLOW],
        [
          () => {
            const points = scene.polyData.getPoints();
            const values = points.getData();
            for (let i = 0; i < values.length; i += 3) {
              values[i] += 10;
            }
            points.modified();
          },
          BACKGROUND,
        ],
      ];
      for (let i = 0; i < hiddenChanges.length; i++) {
        const [change, expected] = hiddenChanges[i];
        scene.actor.setVisibility(false);
        await expectFrames(scene, BACKGROUND);
        change();
        await expectFrames(scene, BACKGROUND);
        scene.actor.setVisibility(true);
        await expectFrames(scene, expected);
      }
    });
  }
);

webgpuIt(
  'WebGPU meshes follow added and removed actors, camera moves, recentering and resizing',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      await expectFrames(scene, RED);

      // A second plane in front of the first
      const front = scene.gc.registerResource(vtkActor.newInstance());
      const frontMapper = scene.gc.registerResource(vtkMapper.newInstance());
      frontMapper.setInputData(createPlane(scene.gc));
      front.setMapper(frontMapper);
      front.getProperty().setLighting(false);
      front.getProperty().setColor(0, 1, 0);
      front.setPosition(0, 0, 1);
      for (let i = 0; i < 2; i++) {
        scene.renderer.addActor(front);
        await expectFrames(scene, GREEN);
        scene.renderer.removeActor(front);
        await expectFrames(scene, RED);
      }

      // Camera moves
      scene.camera.setPosition(10, 0, 4);
      scene.camera.setFocalPoint(10, 0, 0);
      await expectFrames(scene, BACKGROUND);
      scene.camera.setPosition(0, 0, 4);
      scene.camera.setFocalPoint(0, 0, 0);
      await expectFrames(scene, RED);

      // Far moves recenter the stabilized coordinates.
      for (let i = 1; i <= 3; i++) {
        const x = 1000 * i;
        scene.camera.setPosition(x, 0, 4);
        scene.camera.setFocalPoint(x, 0, 0);
        await expectFrames(scene, BACKGROUND);
        scene.actor.setPosition(x, 0, 0);
        await expectFrames(scene, RED);
      }
      scene.camera.setPosition(0, 0, 4);
      scene.camera.setFocalPoint(0, 0, 0);
      await expectFrames(scene, BACKGROUND);
      scene.actor.setPosition(0, 0, 0);
      await expectFrames(scene, RED);

      // The plane covers x from -0.5 to 3.5. In the square view x spans -1
      // to 1, in the wide view -2 to 2.
      scene.actor.setPosition(1.5, 0, 0);
      expectRGB(await scene.rgbAt(0.1, 0.5), BACKGROUND);
      expectRGB(await scene.rgbAt(0.3, 0.5), RED);
      scene.view.setSize(2 * SIZE, SIZE);
      const { width, height } = await scene.renderImage();
      expect([width, height]).toEqual([2 * SIZE, SIZE]);
      expectRGB(await scene.rgbAt(0.3, 0.5), BACKGROUND);
      expectRGB(await scene.rgbAt(0.4, 0.5), RED);
      expectRGB(await scene.rgbAt(0.9, 0.5), RED);
      scene.view.setSize(SIZE, SIZE);
      expectRGB(await scene.rgbAt(0.3, 0.5), RED);
    });
  }
);

// The cell array mappers of a mapper, drawing their fragments in the color
// that the first entry of a storage buffer holds.
function drawFromStorageBuffer(scene, storageBuffer) {
  const label = storageBuffer.getLabel();
  const cellMappers = scene.view.getViewNodeFor(scene.mapper).getChildren();
  cellMappers.forEach((cellMapper) => {
    const replacements = cellMapper.getShaderReplacements();
    const replaceEncoder = replacements.get('replaceShaderRenderEncoder');
    replacements.set('replaceShaderRenderEncoder', (hash, pipeline, input) => {
      const fDesc = pipeline.getShaderDescription('fragment');
      fDesc.setCode(
        fDesc
          .getCode()
          .replace(
            '//VTK::RenderEncoder::Impl',
            `computedColor = ${label}.values[0].color;\n  //VTK::RenderEncoder::Impl`
          )
      );
      replaceEncoder(hash, pipeline, input);
    });
    // A storage buffer puts its own key into the pipeline hash, so the
    // pipeline with these shaders is not shared with mappers without one.
    cellMapper.setSSBO(storageBuffer);
  });
}

function fillStorageBuffer(storageBuffer, device, rgb, instances) {
  storageBuffer.clearData();
  storageBuffer.setNumberOfInstances(instances);
  storageBuffer.addEntry('color', 'vec4<f32>');
  for (let i = 0; i < instances; i++) {
    storageBuffer.setArray('color', i, [...rgb.map((c) => c / 255), 1]);
  }
  storageBuffer.send(device);
}

webgpuIt(
  'WebGPU meshes follow storage buffers and texture views reallocated by their owners',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      await expectFrames(scene, RED);

      // A storage buffer owned outside of the mapper
      const device = scene.view.getDevice();
      const storageBuffer = vtkWebGPUStorageBuffer.newInstance({
        label: 'colorSSBO',
      });
      fillStorageBuffer(storageBuffer, device, GREEN, 1);
      drawFromStorageBuffer(scene, storageBuffer);
      await expectFrames(scene, GREEN);

      // New content written into the same GPU buffer
      storageBuffer.setArray('color', 0, [1, 1, 0, 1]);
      storageBuffer.send(device);
      await expectFrames(scene, YELLOW);

      // Refilling gives the storage buffer a new GPU buffer.
      fillStorageBuffer(storageBuffer, device, WHITE, 4);
      await expectFrames(scene, WHITE);
      fillStorageBuffer(storageBuffer, device, GREEN, 1);
      await expectFrames(scene, GREEN);
      storageBuffer.releaseGraphicsResources();
    });

    // A transmissive plane in front of an opaque one samples the opaque
    // pass, whose color texture gets a new handle when the view is resized.
    await withScene({ texture: false }, async (scene) => {
      const front = scene.gc.registerResource(vtkActor.newInstance());
      const frontMapper = scene.gc.registerResource(vtkMapper.newInstance());
      frontMapper.setInputData(createPlane(scene.gc));
      frontMapper.setStatic(true);
      front.setMapper(frontMapper);
      front.setPosition(0, 0, 1);
      const glass = front.getProperty();
      glass.setInterpolationToPBR();
      glass.setTransmissionFactor(1);
      glass.setRoughness(0);
      glass.setOpacity(0.5);
      scene.renderer.addActor(front);

      const dominant = (rgb) => (rgb[0] > rgb[1] ? 'red' : 'green');
      const backProperty = scene.actor.getProperty();
      const sizes = [SIZE, 2 * SIZE, SIZE];
      for (let i = 0; i < sizes.length; i++) {
        scene.view.setSize(sizes[i], sizes[i]);
        backProperty.setColor(1, 0, 0);
        expect(dominant(await scene.rgbAt())).toBe('red');
        expect(dominant(await scene.rgbAt())).toBe('red');
        backProperty.setColor(0, 1, 0);
        expect(dominant(await scene.rgbAt())).toBe('green');
        expect(dominant(await scene.rgbAt())).toBe('green');
      }
    });
  }
);

// A plane drawn unlit in one color, a fifth of the view wide, centered at x
// in world coordinates.
function addPlaneActor(scene, polyData, rgb, x) {
  const mapper = scene.gc.registerResource(vtkMapper.newInstance());
  mapper.setInputData(polyData);
  mapper.setStatic(true);
  const actor = scene.gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.getProperty().setColor(...rgb.map((c) => c / 255));
  actor.setScale(0.2, 0.2, 1);
  actor.setPosition(x, 0, 1);
  scene.renderer.addActor(actor);
  return actor;
}

function movePoints(polyData, dx) {
  const points = polyData.getPoints();
  const values = points.getData();
  for (let i = 0; i < values.length; i += 3) {
    values[i] += dx;
  }
  points.modified();
}

// Runs a test once with the modified times polled as well and once without.
function eachVerifyMode(name, body) {
  [false, true].forEach((verify) => {
    webgpuIt(`${name}${verify ? ', polling as well' : ''}`, async () => {
      const previous = isVerifyingChanges();
      setVerifyChanges(verify);
      try {
        await body();
      } finally {
        setVerifyChanges(previous);
      }
    });
  });
}

// The left and right planes, at a quarter and three quarters of the view.
async function expectLeftRight(scene, left, right) {
  for (let i = 0; i < 2; i++) {
    expectRGB(await scene.rgbAt(0.25), left);
    expectRGB(await scene.rgbAt(0.75), right);
  }
}

eachVerifyMode(
  'WebGPU meshes follow edits of poly data, arrays and properties shared between actors',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      scene.renderer.removeActor(scene.actor);
      const shared = createPlane(scene.gc);
      const left = addPlaneActor(scene, shared, RED, -0.5);
      const right = addPlaneActor(scene, shared, GREEN, 0.5);
      await expectLeftRight(scene, RED, GREEN);

      // One poly data edited in place
      movePoints(shared, 10);
      await expectLeftRight(scene, BACKGROUND, BACKGROUND);
      movePoints(shared, -10);
      await expectLeftRight(scene, RED, GREEN);

      // One points array in two poly data
      const other = createPlane(scene.gc);
      other.setPoints(shared.getPoints());
      right.getMapper().setInputData(other);
      await expectLeftRight(scene, RED, GREEN);
      movePoints(shared, 10);
      await expectLeftRight(scene, BACKGROUND, BACKGROUND);
      movePoints(other, -10);
      await expectLeftRight(scene, RED, GREEN);

      // One property for two actors
      right.setProperty(left.getProperty());
      await expectLeftRight(scene, RED, RED);
      left.getProperty().setColor(1, 1, 0);
      await expectLeftRight(scene, YELLOW, YELLOW);

      // The same edits twice between two frames
      left.getProperty().setColor(1, 1, 1);
      left.getProperty().setColor(0, 1, 0);
      movePoints(shared, 5);
      movePoints(shared, 5);
      await expectLeftRight(scene, BACKGROUND, BACKGROUND);
      movePoints(shared, -5);
      movePoints(shared, -5);
      await expectLeftRight(scene, GREEN, GREEN);
    });
  }
);

eachVerifyMode(
  'WebGPU meshes follow edits made while their actor is removed',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      await expectFrames(scene, RED);

      // Removed, edited and added again
      scene.renderer.removeActor(scene.actor);
      await expectFrames(scene, BACKGROUND);
      scene.actor.getProperty().setColor(0, 1, 0);
      movePoints(scene.polyData, 10);
      await expectFrames(scene, BACKGROUND);
      scene.renderer.addActor(scene.actor);
      await expectFrames(scene, BACKGROUND);
      movePoints(scene.polyData, -10);
      await expectFrames(scene, GREEN);

      // Removed for good, then edited
      scene.renderer.removeActor(scene.actor);
      await expectFrames(scene, BACKGROUND);
      scene.actor.getProperty().setColor(1, 1, 0);
      movePoints(scene.polyData, 1);
      scene.mapper.modified();
      await expectFrames(scene, BACKGROUND);
    });
  }
);

eachVerifyMode(
  'WebGPU meshes follow lookup tables edited in place',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      const scalars = vtkDataArray.newInstance({
        numberOfComponents: 1,
        values: new Float32Array(scene.polyData.getNumberOfPoints()).fill(0.5),
      });
      scene.polyData.getPointData().setScalars(scalars);
      const lut = vtkColorTransferFunction.newInstance();
      lut.addRGBPoint(0, 0, 1, 0);
      lut.addRGBPoint(1, 0, 1, 0);
      scene.mapper.setLookupTable(lut);
      scene.mapper.setUseLookupTableScalarRange(true);
      scene.mapper.setScalarVisibility(true);
      await expectFrames(scene, GREEN);

      lut.removeAllPoints();
      lut.addRGBPoint(0, 1, 1, 0);
      lut.addRGBPoint(1, 1, 1, 0);
      await expectFrames(scene, YELLOW);
      lut.removeAllPoints();
      lut.addRGBPoint(0, 1, 1, 1);
      lut.addRGBPoint(1, 1, 1, 1);
      await expectFrames(scene, WHITE);
    });
  }
);

eachVerifyMode('WebGPU meshes follow edited and added lights', async () => {
  await withScene({ texture: false }, async (scene) => {
    const property = scene.actor.getProperty();
    property.setLighting(true);
    property.setColor(1, 1, 1);
    property.setAmbient(0);
    property.setDiffuse(1);
    property.setSpecular(0);
    const addLight = (rgb) => {
      const light = vtkLight.newInstance();
      light.setLightTypeToSceneLight();
      light.setPosition(0, 0, 4);
      light.setFocalPoint(0, 0, 0);
      light.setColor(...rgb.map((c) => c / 255));
      scene.renderer.addLight(light);
      return light;
    };
    const light = addLight(RED);
    await expectFrames(scene, RED);

    light.setColor(0, 1, 0);
    await expectFrames(scene, GREEN);
    addLight(RED);
    await expectFrames(scene, YELLOW);
    light.setColor(0, 0, 0);
    await expectFrames(scene, RED);
  });
});

eachVerifyMode(
  'WebGPU meshes follow edits made between renders of two windows sharing data',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const first = await createScene(gc, { texture: false });
      const second = await createScene(gc, {
        texture: false,
        polyData: first.polyData,
      });
      second.actor.setProperty(first.actor.getProperty());
      await expectFrames(first, RED);
      await expectFrames(second, RED);

      movePoints(first.polyData, 10);
      await expectFrames(second, BACKGROUND);
      await expectFrames(first, BACKGROUND);
      movePoints(first.polyData, -10);
      first.actor.getProperty().setColor(0, 1, 0);
      await expectFrames(first, GREEN);
      await expectFrames(second, GREEN);
      first.actor.getProperty().setColor(1, 1, 0);
      expectRGB(await second.rgbAt(), YELLOW);
      expectRGB(await first.rgbAt(), YELLOW);
    } finally {
      gc.releaseResources();
    }
  }
);

eachVerifyMode(
  'WebGPU meshes follow a source that rebuilds its output in place for a static mapper',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      const source = scene.gc.registerResource(
        vtkCubeSource.newInstance({ xLength: 4, yLength: 4, zLength: 0.5 })
      );
      scene.mapper.setInputConnection(source.getOutputPort());
      await expectFrames(scene, RED);
      const output = source.getOutputData();

      source.setCenter(10, 0, 0);
      await expectFrames(scene, BACKGROUND);
      source.setCenter(0, 0, 0);
      await expectFrames(scene, RED);
      expect(source.getOutputData()).toBe(output);
    });
  }
);
