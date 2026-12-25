import { expect, it, onTestFinished, vi } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPoints from 'vtk.js/Sources/Common/Core/Points';
import { FieldAssociations } from 'vtk.js/Sources/Common/DataModel/DataSet/Constants';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkGlyph3DMapper from 'vtk.js/Sources/Rendering/Core/Glyph3DMapper';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkProperty from 'vtk.js/Sources/Rendering/Core/Property';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkScalarBarActor from 'vtk.js/Sources/Rendering/Core/ScalarBarActor';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';
import vtkWebGPUStorageBuffer from 'vtk.js/Sources/Rendering/WebGPU/StorageBuffer';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';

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
async function createScene(gc, { texture = true } = {}) {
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

  const polyData = createPlane(gc);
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
  'WebGPU meshes follow arrays added and removed that are older than the data set',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      const { polyData, mapper } = scene;
      const pointData = polyData.getPointData();
      const cellData = polyData.getCellData();
      const property = scene.actor.getProperty();
      property.setColor(1, 1, 1);
      property.setAmbient(0);
      property.setDiffuse(1);
      property.setSpecular(0);

      const count = polyData.getPoints().getNumberOfPoints();
      const createArray = (name, tuple, tuples = count) => {
        const Type = name === 'Colors' ? Uint8Array : Float32Array;
        const array = vtkDataArray.newInstance({
          name,
          numberOfComponents: tuple.length,
          values: new Type(tuple.length * tuples),
        });
        fill(array, tuple);
        return array;
      };
      const [red, green] = [RED, GREEN].map((rgb) =>
        createArray('Colors', rgb)
      );
      const [yellowCells, greenCells] = [YELLOW, GREEN].map((rgb) =>
        createArray('Colors', rgb, polyData.getNumberOfCells())
      );
      const sideways = createArray('Normals', [1, 0, 0]);
      const [left, right] = [0.25, 0.75].map((s) =>
        createArray('TextureCoordinates', [s, 0.5])
      );
      polyData.modified();
      await expectFrames(scene, WHITE);

      // Point scalars, one array per time step
      pointData.addArray(red);
      pointData.setActiveScalars('Colors');
      await expectFrames(scene, RED);
      pointData.addArray(green);
      await expectFrames(scene, GREEN);
      pointData.removeArray('Colors');
      await expectFrames(scene, WHITE);

      // An array that the mapper asks for by its name
      mapper.setScalarModeToUsePointFieldData();
      mapper.setColorByArrayName('Colors');
      await expectFrames(scene, WHITE);
      pointData.addArray(red);
      await expectFrames(scene, RED);
      mapper.setScalarModeToUseCellFieldData();
      mapper.setColorModeToDirectScalars();
      await expectFrames(scene, WHITE);
      cellData.addArray(yellowCells);
      await expectFrames(scene, YELLOW);
      cellData.addArray(greenCells);
      await expectFrames(scene, GREEN);
      cellData.removeArray('Colors');
      await expectFrames(scene, WHITE);

      // A headlight on the normals: white where they face the camera and
      // black where they point to the side. A plane without normals gets its
      // own, which face the camera.
      property.setLighting(true);
      await expectFrames(scene, WHITE, 60);
      pointData.addArray(sideways);
      await expectFrames(scene, BLACK, 60);
      pointData.removeArray('Normals');
      await expectFrames(scene, WHITE, 60);
      property.setLighting(false);

      // Texture coordinates pick the left or right texel of a 2 x 1 texture.
      scene.actor.addTexture(createTexture(scene.gc, imageOf([RED, GREEN])));
      pointData.addArray(left);
      await expectFrames(scene, RED);
      pointData.addArray(right);
      await expectFrames(scene, GREEN);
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

// The same object, which adds the name of each member that is read to a set.
function recordReads(object, reads) {
  return new Proxy(object, {
    get(target, name) {
      reads.add(name);
      return target[name];
    },
  });
}

webgpuIt(
  'WebGPU meshes prepare nothing in a frame without changes, and after an edit only what it concerns',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      const { actor, polyData } = scene;
      const property = actor.getProperty();
      const reads = new Set();
      actor.setProperty(recordReads(property, reads));
      actor.setMapper(recordReads(scene.mapper, reads));

      // One getter that only this part of the preparation reads
      const parts = {
        inputs: 'getRepresentation',
        textures: 'getRoughnessTexture',
        vertices: 'getScalarMode',
        uniforms: 'getRoughness',
        pipeline: 'getAlphaMode',
      };
      const prepare = async (edit, expected) => {
        edit();
        reads.clear();
        expectRGB(await scene.rgbAt(), expected);
        return Object.keys(parts).filter((part) => reads.has(parts[part]));
      };

      const all = Object.keys(parts);
      expect(await prepare(() => {}, RED)).toEqual(all);
      expect(await prepare(() => {}, RED)).toEqual([]);
      expect(await prepare(() => scene.camera.azimuth(5), RED)).toEqual([]);
      expect(await prepare(() => actor.setScale(0.1, 1, 1), RED)).toEqual([
        'inputs',
      ]);
      expect(await prepare(() => property.setColor(0, 1, 0), GREEN)).toEqual([
        'inputs',
        'textures',
        'uniforms',
        'pipeline',
      ]);
      expect(
        await prepare(() => polyData.getPoints().modified(), GREEN)
      ).toEqual(['inputs', 'vertices', 'pipeline']);
      expect(await prepare(() => {}, GREEN)).toEqual([]);
    });
  }
);

webgpuIt('WebGPU glyphs fill their uniforms only after an edit', async () => {
  await withScene({ texture: false }, async (scene) => {
    const { gc, actor, camera } = scene;
    const points = gc.registerResource(vtkPolyData.newInstance());
    points.getPoints().setData(Float32Array.of(-0.5, 0, 0, 0.5, 0, 0), 3);
    const mapper = gc.registerResource(vtkGlyph3DMapper.newInstance());
    mapper.setInputData(points, 0);
    mapper.setInputData(scene.polyData, 1);
    mapper.setScaling(false);
    actor.setMapper(mapper);
    const property = actor.getProperty();
    const reads = new Set();
    actor.setProperty(recordReads(property, reads));
    const fillsUniforms = async (edit, expected) => {
      edit();
      reads.clear();
      expectRGB(await scene.rgbAt(), expected);
      return reads.has('getRoughness');
    };

    expect(await fillsUniforms(() => {}, RED)).toBe(true);
    expect(await fillsUniforms(() => {}, RED)).toBe(false);
    expect(await fillsUniforms(() => camera.azimuth(5), RED)).toBe(false);
    const setGreen = () => property.setColor(0, 1, 0);
    expect(await fillsUniforms(setGreen, GREEN)).toBe(true);
    expect(await fillsUniforms(() => {}, GREEN)).toBe(false);
  });
});

webgpuIt(
  'WebGPU meshes keep their cell colors in the same buffer over a selection and new points',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      const { polyData, mapper, renderer, view } = scene;
      const colors = vtkDataArray.newInstance({
        name: 'Colors',
        numberOfComponents: 3,
        values: new Uint8Array(3 * polyData.getNumberOfCells()),
      });
      fill(colors, RED);
      polyData.getCellData().setScalars(colors);
      mapper.setScalarModeToUseCellData();
      mapper.setColorModeToDirectScalars();
      const createBuffer = vi.spyOn(
        view.getDevice().getHandle(),
        'createBuffer'
      );
      onTestFinished(() => createBuffer.mockRestore());
      const countColorBuffers = () =>
        createBuffer.mock.calls.filter(([{ label }]) =>
          label?.includes('cellColorSSBO')
        ).length;
      await expectFrames(scene, RED);
      expect(countColorBuffers()).toBe(1);

      const selector = view.getSelector();
      selector.setFieldAssociation(FieldAssociations.FIELD_ASSOCIATION_CELLS);
      const [selection] = await selector.selectAsync(renderer, 9, 9, 9, 9);
      expect(selection.getProperties().prop).toBe(scene.actor);
      await expectFrames(scene, RED);
      expect(countColorBuffers()).toBe(1);

      polyData.getPoints().modified();
      await expectFrames(scene, RED);
      expect(countColorBuffers()).toBe(1);

      fill(colors, GREEN);
      await expectFrames(scene, GREEN);
      expect(countColorBuffers()).toBe(2);
    });
  }
);

webgpuIt('WebGPU meshes without field data show RGB cell colors', async () => {
  await withScene({ texture: false }, async (scene) => {
    const { polyData, mapper } = scene;
    const colors = vtkDataArray.newInstance({
      name: 'Colors',
      numberOfComponents: 3,
      values: new Uint8Array(3 * polyData.getNumberOfCells()),
    });
    fill(colors, GREEN);
    polyData.getCellData().setScalars(colors);
    polyData.setFieldData(null);
    mapper.setScalarModeToUseCellData();
    mapper.setColorModeToDirectScalars();
    await expectFrames(scene, GREEN);
  });
});

webgpuIt.each([
  ['cell', 'data set'],
  ['cell', 'cell data'],
  ['cell', 'mapper'],
  ['named point', 'data set'],
  ['named point', 'point data'],
  ['named point', 'mapper'],
])(
  'WebGPU meshes show RGBA %s colors edited in place after modified() of the %s',
  async (kind, name) => {
    await withScene({ texture: false }, async (scene) => {
      const { polyData, mapper } = scene;
      const cellData = polyData.getCellData();
      const pointData = polyData.getPointData();
      const isCell = kind === 'cell';
      const count = isCell
        ? polyData.getNumberOfCells()
        : polyData.getNumberOfPoints();
      const values = new Uint8Array(4 * count);
      const paint = (rgb) => {
        for (let i = 0; i < values.length; i += 4) {
          values.set([...rgb, 255], i);
        }
      };
      paint(RED);
      const colors = vtkDataArray.newInstance({
        name: 'Colors',
        numberOfComponents: 4,
        values,
      });
      if (isCell) {
        cellData.setScalars(colors);
        mapper.setScalarModeToUseCellData();
      } else {
        pointData.addArray(colors);
        mapper.setScalarModeToUsePointData();
        mapper.setColorByArrayName('Colors');
      }
      mapper.setColorModeToDirectScalars();
      await expectFrames(scene, RED);

      paint(GREEN);
      const edited = {
        'data set': polyData,
        'cell data': cellData,
        'point data': pointData,
        mapper,
      };
      edited[name].modified();
      await expectFrames(scene, GREEN);
    });
  }
);

webgpuIt(
  'WebGPU meshes draw their edges the same after a point selection',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      const source = scene.gc.registerResource(
        vtkPlaneSource.newInstance({ xResolution: 4, yResolution: 4 })
      );
      source.update();
      scene.mapper.setInputData(source.getOutputData());
      scene.actor.getProperty().setEdgeVisibility(true);
      const before = await scene.renderImage();

      // It brings the points in front of the surface that they are on.
      const selector = scene.view.getSelector();
      selector.setFieldAssociation(FieldAssociations.FIELD_ASSOCIATION_POINTS);
      await selector.selectAsync(scene.renderer, 0, 0, SIZE, SIZE);

      const after = await scene.renderImage();
      expect(countDifferingPixels(after, before)).toBe(0);
      scene.actor.setVisibility(false);
      const empty = await scene.renderImage();
      expect(countDifferingPixels(empty, before)).toBeGreaterThan(0);
    });
  }
);

webgpuIt(
  'WebGPU actors are asked once in a frame whether they are opaque',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      const { actor, renderer } = scene;
      const property = actor.getProperty();
      let questions = 0;
      const askedActor = {
        ...actor,
        getIsOpaque: () => {
          questions++;
          return actor.getIsOpaque();
        },
      };
      renderer.removeActor(actor);
      renderer.addActor(askedActor);
      const expectFrame = async (expected) => {
        questions = 0;
        expectRGB(await scene.rgbAt(), expected);
        expect(questions).toBe(1);
      };
      await expectFrame(RED);
      await expectFrame(RED);

      property.setOpacity(0.5);
      await expectFrame([128, 0, 128]);

      // Only opaque actors take part in a selection, also when no frame was
      // drawn since they became opaque.
      property.setOpacity(1);
      const selector = scene.view.getSelector();
      const [selection] = await selector.selectAsync(renderer, 9, 9, 9, 9);
      expect(selection.getProperties().prop).toBe(askedActor);
      await expectFrame(RED);
    });
  }
);

webgpuIt(
  'WebGPU meshes follow image data edited in place under a texture',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      const { gc, actor } = scene;
      actor.getProperty().setColor(1, 1, 1);
      const scalars = vtkDataArray.newInstance({
        numberOfComponents: 4,
        values: new Uint8Array(64),
      });
      fill(scalars, [...RED, 255]);
      const image = gc.registerResource(vtkImageData.newInstance());
      image.setDimensions(4, 4, 1);
      image.getPointData().setScalars(scalars);
      const texture = gc.registerResource(vtkTexture.newInstance());
      texture.setInputData(image);
      actor.addTexture(texture);
      await expectFrames(scene, RED);

      fill(scalars, [...GREEN, 255]);
      await expectFrames(scene, GREEN);
    });
  }
);

webgpuIt(
  'WebGPU meshes follow each face of a cube map edited in place',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      const { gc, actor } = scene;
      actor.getProperty().setColor(1, 1, 1);
      const texture = gc.registerResource(
        vtkTexture.newInstance({ cubeMap: true })
      );
      const faces = Array.from({ length: 6 }, (_, face) => {
        const scalars = vtkDataArray.newInstance({
          numberOfComponents: 4,
          values: new Uint8Array(64),
        });
        fill(scalars, [...RED, 255]);
        const image = gc.registerResource(vtkImageData.newInstance());
        image.setDimensions(4, 4, 1);
        image.getPointData().setScalars(scalars);
        texture.setInputData(image, face);
        return scalars;
      });
      actor.addTexture(texture);
      const count = scene.polyData.getPoints().getNumberOfPoints();
      const directions = vtkDataArray.newInstance({
        name: 'TextureCoordinates',
        numberOfComponents: 3,
        values: new Float32Array(3 * count),
      });
      scene.polyData.getPointData().setTCoords(directions);

      for (let face = 0; face < 6; face++) {
        // The faces are in the order +x, -x, +y, -y, +z and -z.
        const direction = [0, 0, 0];
        direction[Math.floor(face / 2)] = face % 2 ? -1 : 1;
        fill(directions, direction);
        await expectFrames(scene, RED);
        fill(faces[face], [...GREEN, 255]);
        await expectFrames(scene, GREEN);
      }
    });
  }
);

webgpuIt(
  'WebGPU glyphs follow instance colors that appear after the first frame',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      const { gc, renderer } = scene;
      scene.actor.setVisibility(false);
      const points = gc.registerResource(vtkPolyData.newInstance());
      points.getPoints().setData(Float32Array.of(-0.5, 0, 0, 0.5, 0, 0), 3);
      const square = gc.registerResource(
        vtkPlaneSource.newInstance({
          origin: [-0.25, -0.25, 0],
          point1: [0.25, -0.25, 0],
          point2: [-0.25, 0.25, 0],
        })
      );
      const mapper = gc.registerResource(vtkGlyph3DMapper.newInstance());
      mapper.setInputData(points, 0);
      mapper.setInputConnection(square.getOutputPort(), 1);
      mapper.setScaling(false);
      const glyphs = gc.registerResource(vtkActor.newInstance());
      glyphs.setMapper(mapper);
      glyphs.getProperty().setLighting(false);
      renderer.addActor(glyphs);
      const expectGlyphs = async (left, right) => {
        for (let i = 0; i < 2; i++) {
          expectRGB(await scene.rgbAt(0.25, 0.5), left);
          expectRGB(await scene.rgbAt(0.75, 0.5), right);
        }
      };
      await expectGlyphs(WHITE, WHITE);

      points.getPointData().setScalars(
        vtkDataArray.newInstance({
          name: 'colors',
          numberOfComponents: 3,
          values: Uint8Array.of(...RED, ...GREEN),
        })
      );
      points.modified();
      await expectGlyphs(RED, GREEN);
    });
  }
);

webgpuIt(
  'WebGPU scalar bars draw a moved bar in the first frame after the move',
  async () => {
    await withScene({ texture: false }, async (scene) => {
      const { gc, view, renderer } = scene;
      scene.actor.setVisibility(false);
      view.setSize(200, 200);
      const colors = gc.registerResource(
        vtkColorTransferFunction.newInstance()
      );
      colors.addRGBPoint(0, 1, 0, 0);
      colors.addRGBPoint(1, 0, 1, 0);
      const bar = gc.registerResource(vtkScalarBarActor.newInstance());
      bar.setScalarsToColors(colors);
      bar.setAutomated(false);
      bar.setBoxSize([1, 0.3]);
      bar.setBoxPosition([-0.5, -0.9]);
      renderer.addActor(bar);
      await scene.renderImage();
      const before = await scene.renderImage();

      bar.setBoxPosition([-0.9, -0.9]);
      const first = await scene.renderImage();
      const second = await scene.renderImage();
      expect(first.data).not.toEqual(before.data);
      expect(first.data).toEqual(second.data);
    });
  }
);
