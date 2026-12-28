// The scenes, their timing, their GPU call counts and their pictures. page.html loads them for one vtk.js tree.
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import 'vtk.js/Sources/Rendering/Profiles/All';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkCellArray from 'vtk.js/Sources/Common/Core/CellArray';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkGlyph3DMapper from 'vtk.js/Sources/Rendering/Core/Glyph3DMapper';
import vtkImageCPRMapper from 'vtk.js/Sources/Rendering/Core/ImageCPRMapper';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageMapper from 'vtk.js/Sources/Rendering/Core/ImageMapper';
import vtkImageProperty from 'vtk.js/Sources/Rendering/Core/ImageProperty';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import vtkSphereMapper from 'vtk.js/Sources/Rendering/Core/SphereMapper';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';
import vtkStickMapper from 'vtk.js/Sources/Rendering/Core/StickMapper';
import vtkVolume from 'vtk.js/Sources/Rendering/Core/Volume';
import vtkVolumeMapper from 'vtk.js/Sources/Rendering/Core/VolumeMapper';

const BATCHES = 40;
let API = 'WebGL';
let POINTS = 300000;
let STEPS = true;

// ---------------------------------------------------------------- counters
const counts = {};
const add = (name, n = 1) => {
  counts[name] = (counts[name] ?? 0) + n;
};
const byteLengthOf = (args) => {
  for (let i = args.length - 1; i >= 0; i--) {
    const a = args[i];
    if (ArrayBuffer.isView(a) || a instanceof ArrayBuffer) return a.byteLength;
  }
  return 0;
};
let unpatch = () => {};
function patch() {
  const undo = [];
  const wrap = (proto, name, onCall) => {
    if (typeof Object.getOwnPropertyDescriptor(proto, name)?.value !== 'function') return;
    const original = proto[name];
    proto[name] = function wrapped(...args) {
      onCall(name, args);
      return original.apply(this, args);
    };
    undo.push(() => {
      proto[name] = original;
    });
  };
  if (API === 'WebGL') {
    const proto = WebGL2RenderingContext.prototype;
    Object.getOwnPropertyNames(proto).forEach((n) =>
      wrap(proto, n, (name, args) => {
        add('calls');
        if (/^draw/.test(name) && name !== 'drawBuffers') add('draws');
        if (/^(tex(Sub)?Image|compressedTex)/.test(name)) {
          add('texUploads');
          add('texBytes', byteLengthOf(args));
        }
        if (/^buffer(Sub)?Data$/.test(name)) {
          add('bufUploads');
          add('bufBytes', byteLengthOf(args));
        }
        if (/^(get(Parameter|Error|ProgramParameter|ShaderParameter|UniformLocation|AttribLocation|Active|FramebufferAtt)|readPixels|checkFramebufferStatus|finish)/.test(name)) add('readbacks');
        if (/^(linkProgram|compileShader)$/.test(name)) add('compiles');
        if (/^create/.test(name)) add('creates');
        if (/^uniform/.test(name)) add('uniforms');
        if (/^bindTexture$/.test(name)) add('texBinds');
      })
    );
  } else {
    [
      GPUDevice, GPUQueue, GPUCommandEncoder, GPURenderPassEncoder, GPURenderBundleEncoder, GPUTexture, GPUBuffer,
    ].forEach((cls) =>
      Object.getOwnPropertyNames(cls.prototype).forEach((n) =>
        wrap(cls.prototype, n, (name, args) => {
          add('calls');
          if (/^draw/.test(name)) add('draws');
          if (name === 'writeBuffer') {
            add('bufUploads');
            const data = args[2];
            const size = args[4];
            const unit = data.BYTES_PER_ELEMENT ?? 1;
            add('bufBytes', size !== undefined ? size * unit : data.byteLength);
          }
          if (name === 'writeTexture') {
            add('texUploads');
            add('texBytes', args[1].byteLength);
          }
          if (/^create(Render|Compute)?Pipeline|^createShaderModule/.test(name)) add('compiles');
          if (/^create/.test(name)) add('creates');
          if (/^create(Buffer|Texture)$/.test(name)) add('allocs');
          if (name === 'beginRenderPass') add('passes');
          if (name === 'mapAsync') add('readbacks');
        })
      )
    );
  }
  unpatch = () => undo.forEach((f) => f());
}
const takeCounts = (frames) => {
  const out = {};
  Object.keys(counts).forEach((k) => {
    out[k] = Math.round((counts[k] / frames) * 100) / 100;
    delete counts[k];
  });
  return out;
};

// ------------------------------------------------------------------- views
function createView(size) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const renderWindow = vtkRenderWindow.newInstance();
  const renderer = vtkRenderer.newInstance({ background: [0.1, 0.2, 0.3] });
  renderWindow.addRenderer(renderer);
  const view = renderWindow.newAPISpecificView(API);
  view.setContainer(container);
  renderWindow.addView(view);
  view.setSize(size, size);
  const interactor = vtkRenderWindowInteractor.newInstance();
  interactor.setView(view);
  // initialize() renders. With WebGPU that frame would wait for the device and then draw the whole scene,
  // before the first frame is timed.
  interactor.setEnableRender(false);
  interactor.initialize();
  interactor.setEnableRender(true);
  return { container, renderWindow, renderer, view, interactor };
}
async function finish(view) {
  if (API === 'WebGL') {
    const gl = view.getContext();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  } else {
    await view.getDevice().getHandle().queue.onSubmittedWorkDone();
  }
}

// -------------------------------------------------------------------- data
function createImage(dims, Type, fn) {
  const [nx, ny, nz] = dims;
  const values = new Type(nx * ny * nz);
  let i = 0;
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) values[i++] = fn(x, y, z);
  const image = vtkImageData.newInstance();
  image.setDimensions(...dims);
  image.setSpacing(0.8, 0.8, 1.5);
  image.getPointData().setScalars(vtkDataArray.newInstance({ name: 's', values }));
  return image;
}
const ct = (dims) =>
  createImage(dims, Int16Array, (x, y, z) => ((x * 7 + y * 13 + z * 29) % 2000) - 1000);
const labels = (dims) =>
  createImage(dims, Uint8Array, (x, y) => ((x >> 4) + (y >> 4)) % 4);
const rainbow = () => {
  const f = vtkColorTransferFunction.newInstance();
  f.addRGBPoint(-1000, 0, 0, 0);
  f.addRGBPoint(0, 1, 0, 0);
  f.addRGBPoint(1000, 1, 1, 1);
  return f;
};
const ramp = () => {
  const f = vtkPiecewiseFunction.newInstance();
  f.addPoint(-1000, 0);
  f.addPoint(1000, 0.2);
  return f;
};
function labelProperty() {
  const property = vtkImageProperty.newInstance();
  const color = vtkColorTransferFunction.newInstance();
  const opacity = vtkPiecewiseFunction.newInstance();
  [0, 1, 2, 3].forEach((l) => {
    color.addRGBPoint(l, l === 1 ? 1 : 0, l === 2 ? 1 : 0, l === 3 ? 1 : 0);
    opacity.addPoint(l, l ? 0.7 : 0);
  });
  property.setRGBTransferFunction(0, color);
  property.setScalarOpacity(0, opacity);
  property.setInterpolationTypeToNearest();
  property.setUseLabelOutline(true);
  property.setLabelOutlineThickness([2, 2, 2]);
  property.setLabelOutlineOpacity(1);
  property.setUseLookupTableScalarRange(true);
  return property;
}
function sliceActor(image, property) {
  const mapper = vtkImageMapper.newInstance();
  mapper.setInputData(image);
  mapper.setKSlice(10);
  const actor = vtkImageSlice.newInstance();
  actor.setMapper(mapper);
  if (property) actor.setProperty(property);
  else {
    actor.getProperty().setColorWindow(1000);
    actor.getProperty().setColorLevel(0);
  }
  return { mapper, actor };
}
function stream(image, actor, dims) {
  return (i) => {
    const k = i % dims[2];
    const scalars = image.getPointData().getScalars();
    const data = scalars.getData();
    const start = k * dims[0] * dims[1];
    data[start] = (i % 2000) - 1000;
    actor.getProperty().setUpdatedExtents?.([[0, dims[0] - 1, 0, dims[1] - 1, k, k]]);
    scalars.modified();
    image.modified();
  };
}
function meshActor(res = 60, withScalars = true) {
  const source = vtkSphereSource.newInstance({ thetaResolution: res, phiResolution: res });
  source.update();
  const poly = source.getOutputData();
  if (withScalars) {
    const n = poly.getPoints().getNumberOfPoints();
    poly.getPointData().setScalars(
      vtkDataArray.newInstance({ name: 'v', values: Float32Array.from({ length: n }, (_, i) => i / n) })
    );
  }
  const mapper = vtkMapper.newInstance();
  mapper.setInputData(poly);
  const actor = vtkActor.newInstance();
  actor.setMapper(mapper);
  return { poly, mapper, actor };
}
function randomPoints(n) {
  const values = new Float32Array(n * 3);
  let seed = 1;
  for (let i = 0; i < values.length; i++) {
    seed = (seed * 16807) % 2147483647;
    values[i] = (seed / 2147483647) * 20 - 10;
  }
  const poly = vtkPolyData.newInstance();
  poly.getPoints().setData(values, 3);
  return poly;
}

// ------------------------------------------------------------------ scenes
// Point mappers exist only in the renderer features, so they are looked up instead of imported.
const optional = import.meta.glob(
  [
    'vtk.js/Sources/Rendering/Core/PointGaussianMapper/index.js',
    'vtk.js/Sources/Rendering/Core/PointSpriteMapper/index.js',
    'vtk.js/Sources/Rendering/WebGPU/EDLPass/index.js',
    'vtk.js/Sources/Rendering/WebGPU/ForwardPass/index.js',
    'vtk.js/Sources/Rendering/WebGPU/SourceOverTranslucentPass/index.js',
  ],
  { eager: true, import: 'default' }
);
const pageStorage = Object.values(
  import.meta.glob('vtk.js/Sources/Rendering/WebGPU/GaussianPageStorage/index.js', { eager: true })
)[0];
// A scene can hold work that needs the device under this key, which is no phase.
const PREPARE = Symbol('prepare');
const find = (name) => Object.entries(optional).find(([path]) => path.includes(`/${name}/index.js`))?.[1];
function pointCloud(n) {
  const poly = randomPoints(n);
  poly.getPointData().setScalars(
    vtkDataArray.newInstance({ name: 'v', values: Float32Array.from({ length: n }, (_, i) => (i % 1000) / 1000) })
  );
  return poly;
}

// Splats with three scales, a rotation and an opacity each, in a random order.
function gaussianMapper(settings) {
  const vtkPointGaussianMapper = find('PointGaussianMapper');
  if (!vtkPointGaussianMapper) return null;
  const poly = pointCloud(POINTS);
  const random = (() => {
    let seed = 7;
    return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  })();
  const add = (name, numberOfComponents, value) =>
    poly.getPointData().addArray(
      vtkDataArray.newInstance({ name, numberOfComponents, values: Float32Array.from({ length: POINTS * numberOfComponents }, value) })
    );
  add('scale', 3, () => 0.002 + 0.01 * random());
  add('rotation', 4, () => random() - 0.5);
  add('opacity', 1, () => 0.2 + 0.7 * random());
  const order = Uint32Array.from({ length: POINTS }, (_, i) => i);
  for (let i = POINTS - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const mapper = vtkPointGaussianMapper.newInstance({
    scaleFactor: 1,
    emissive: false,
    anisotropic: true,
    scaleArray: 'scale',
    rotationArray: 'rotation',
    opacityArray: 'opacity',
    pointOrder: vtkDataArray.newInstance({ numberOfComponents: 1, values: order }),
    ...settings,
  });
  mapper.setInputData(poly);
  return mapper;
}
function gaussians({ renderer }, settings) {
  const mapper = gaussianMapper(settings);
  if (!mapper) return null;
  const actor = vtkActor.newInstance();
  actor.setMapper(mapper);
  renderer.addActor(actor);
  return { still, camera: camera({ renderer }) };
}

const camera = ({ renderer }) => () => {
  renderer.getActiveCamera().azimuth(1);
  renderer.resetCameraClippingRange();
};
const still = () => {};
const scenes = {
  slice({ renderer }) {
    const dims = [256, 256, 40];
    const image = ct(dims);
    const { mapper, actor } = sliceActor(image);
    renderer.addActor(actor);
    return {
      still,
      window: (i) => actor.getProperty().setColorWindow(1000 + i),
      scroll: (i) => mapper.setKSlice(i % dims[2]),
      stream: stream(image, actor, dims),
    };
  },
  overlay({ renderer }) {
    const dims = [256, 256, 20];
    const image = ct(dims);
    const labelImage = labels(dims);
    const a = sliceActor(image);
    const b = sliceActor(labelImage, labelProperty());
    renderer.addActor(a.actor);
    renderer.addActor(b.actor);
    return {
      still,
      scroll: (i) => {
        a.mapper.setKSlice(i % dims[2]);
        b.mapper.setKSlice(i % dims[2]);
      },
      thickness: (i) => b.actor.getProperty().setLabelOutlineThickness([1 + (i % 3), 2, 2]),
    };
  },
  reslice({ renderer }) {
    const dims = [128, 128, 60];
    const image = ct(dims);
    const plane = vtkPlane.newInstance();
    plane.setNormal(0.2, 0.3, 0.93);
    plane.setOrigin(image.getCenter());
    const mapper = vtkImageResliceMapper.newInstance();
    mapper.setInputData(image);
    mapper.setSlicePlane(plane);
    const actor = vtkImageSlice.newInstance();
    actor.setMapper(mapper);
    actor.getProperty().setColorWindow(1000);
    actor.getProperty().setColorLevel(0);
    renderer.addActor(actor);
    const [cx, cy, cz] = image.getCenter();
    return {
      still,
      move: (i) => plane.setOrigin(cx, cy, cz + (i % 10)),
      window: (i) => actor.getProperty().setColorWindow(1000 + i),
      stream: stream(image, actor, dims),
    };
  },
  slab({ renderer }) {
    const dims = [128, 128, 60];
    const image = ct(dims);
    const plane = vtkPlane.newInstance();
    plane.setNormal(0, 0, 1);
    plane.setOrigin(image.getCenter());
    const mapper = vtkImageResliceMapper.newInstance();
    mapper.setInputData(image);
    mapper.setSlicePlane(plane);
    mapper.setSlabThickness(15);
    mapper.setSlabType(2);
    const actor = vtkImageSlice.newInstance();
    actor.setMapper(mapper);
    actor.getProperty().setColorWindow(1000);
    actor.getProperty().setColorLevel(0);
    renderer.addActor(actor);
    const [cx, cy, cz] = image.getCenter();
    return { still, move: (i) => plane.setOrigin(cx, cy, cz + (i % 10)) };
  },
  slabLabels({ renderer }) {
    // Outlined labels projected through a slab; most of the slice is background.
    const dims = [128, 128, 60];
    const image = createImage(dims, Uint8Array, (x, y, z) =>
      Math.hypot(x - 64, y - 64, z - 30) < 20 ? 1 + ((x >> 3) % 3) : 0
    );
    const plane = vtkPlane.newInstance();
    plane.setNormal(0, 0, 1);
    plane.setOrigin(image.getCenter());
    const mapper = vtkImageResliceMapper.newInstance();
    mapper.setInputData(image);
    mapper.setSlicePlane(plane);
    mapper.setSlabThickness(15);
    mapper.setSlabType(1);
    const actor = vtkImageSlice.newInstance();
    actor.setMapper(mapper);
    actor.setProperty(labelProperty());
    renderer.addActor(actor);
    return { still };
  },
  slabManyLabels({ renderer }) {
    // The same with labels over most of the slice.
    const dims = [128, 128, 60];
    const image = createImage(dims, Uint8Array, (x, y, z) =>
      Math.hypot(x - 64, y - 64, z - 30) < 60 ? 1 + ((x >> 3) % 3) : 0
    );
    const plane = vtkPlane.newInstance();
    plane.setNormal(0, 0, 1);
    plane.setOrigin(image.getCenter());
    const mapper = vtkImageResliceMapper.newInstance();
    mapper.setInputData(image);
    mapper.setSlicePlane(plane);
    mapper.setSlabThickness(15);
    mapper.setSlabType(1);
    const actor = vtkImageSlice.newInstance();
    actor.setMapper(mapper);
    actor.setProperty(labelProperty());
    renderer.addActor(actor);
    return { still };
  },
  mpr({ renderer }) {
    // Three planes through one image, each with a label map overlay.
    const dims = [96, 96, 60];
    const image = ct(dims);
    const labelImage = labels(dims);
    const property = vtkImageProperty.newInstance();
    property.setColorWindow(1000);
    property.setColorLevel(0);
    const labelProp = labelProperty();
    const center = image.getCenter();
    const planes = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ].map((normal) => {
      const plane = vtkPlane.newInstance();
      plane.setNormal(...normal);
      plane.setOrigin(center);
      [
        [image, property],
        [labelImage, labelProp],
      ].forEach(([input, ppty]) => {
        const mapper = vtkImageResliceMapper.newInstance();
        mapper.setInputData(input);
        mapper.setSlicePlane(plane);
        const actor = vtkImageSlice.newInstance();
        actor.setMapper(mapper);
        actor.setProperty(ppty);
        renderer.addActor(actor);
      });
      return plane;
    });
    return {
      still,
      camera: camera({ renderer }),
      scroll: (i) => planes[i % 3].setOrigin(center.map((c) => c + (i % 7))),
      window: (i) => property.setColorWindow(1000 + i),
    };
  },
  cpr({ renderer }) {
    const dims = [64, 64, 64];
    const image = ct(dims);
    const line = vtkPolyData.newInstance();
    line.getPoints().setData(Float32Array.from([25, 25, 4, 25, 25, 45, 25, 25, 90]), 3);
    line.getLines().setData(Uint16Array.from([3, 0, 1, 2]));
    const mapper = vtkImageCPRMapper.newInstance();
    mapper.setUseUniformOrientation(true);
    mapper.setImageData(image);
    mapper.setCenterlineData(line);
    mapper.setWidth(40);
    const actor = vtkImageSlice.newInstance();
    actor.setMapper(mapper);
    actor.getProperty().setColorWindow(1000);
    actor.getProperty().setColorLevel(0);
    renderer.addActor(actor);
    return {
      still,
      width: (i) => mapper.setWidth(40 + (i % 5)),
      window: (i) => actor.getProperty().setColorWindow(1000 + i),
    };
  },
  volume({ renderer }) {
    const dims = [128, 128, 128];
    const image = ct(dims);
    const mapper = vtkVolumeMapper.newInstance();
    mapper.setInputData(image);
    mapper.setSampleDistance(1);
    const actor = vtkVolume.newInstance();
    actor.setMapper(mapper);
    actor.getProperty().setRGBTransferFunction(0, rainbow());
    const opacity = ramp();
    actor.getProperty().setScalarOpacity(0, opacity);
    actor.getProperty().setInterpolationTypeToLinear();
    renderer.addVolume(actor);
    return {
      still,
      camera: camera({ renderer }),
      opacity: (i) => opacity.addPoint(500, 0.05 + (i % 10) / 100),
      stream: stream(image, actor, dims),
    };
  },
  mesh({ renderer }) {
    const { poly, actor } = meshActor(80);
    renderer.addActor(actor);
    return {
      still,
      camera: camera({ renderer }),
      color: (i) => actor.getProperty().setAmbient((i % 10) / 100),
      matrix: (i) => actor.setPosition(i % 5, 0, 0),
      scalars: () => poly.getPointData().getScalars().modified(),
      points: () => poly.getPoints().modified(),
    };
  },
  actors({ renderer }) {
    const actors = [];
    for (let i = 0; i < 200; i++) {
      const { actor } = meshActor(6, false);
      actor.setPosition(i % 20, Math.floor(i / 20), 0);
      actors.push(actor);
      renderer.addActor(actor);
    }
    return {
      still,
      camera: camera({ renderer }),
      one: (i) => actors[i % 200].getProperty().setColor(1, (i % 10) / 10, 0),
    };
  },
  translucent({ renderer }) {
    for (let i = 0; i < 20; i++) {
      const { actor } = meshActor(10, false);
      actor.setPosition(i % 5, Math.floor(i / 5), i / 10);
      actor.getProperty().setOpacity(0.5);
      renderer.addActor(actor);
    }
    return { still, camera: camera({ renderer }) };
  },
  glyph({ renderer }) {
    const poly = randomPoints(400);
    const mapper = vtkGlyph3DMapper.newInstance();
    mapper.setInputData(poly, 0);
    mapper.setInputConnection(vtkConeSource.newInstance().getOutputPort(), 1);
    mapper.setOrientationModeToDirection?.();
    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    renderer.addActor(actor);
    return {
      still,
      camera: camera({ renderer }),
      points: () => poly.getPoints().modified(),
    };
  },
  spheres({ renderer }) {
    const poly = randomPoints(400);
    const mapper = vtkSphereMapper.newInstance();
    mapper.setInputData(poly);
    mapper.setRadius(0.5);
    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    renderer.addActor(actor);
    return {
      still,
      camera: camera({ renderer }),
      radius: (i) => mapper.setRadius(0.5 + (i % 10) / 50),
    };
  },
  sticks({ renderer }) {
    const poly = randomPoints(400);
    const directions = new Float32Array(1200).fill(0.57);
    poly.getPointData().addArray(vtkDataArray.newInstance({ name: 'o', values: directions, numberOfComponents: 3 }));
    const mapper = vtkStickMapper.newInstance();
    mapper.setInputData(poly);
    mapper.setOrientationArray('o');
    mapper.setRadius(0.2);
    mapper.setLength(1);
    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    renderer.addActor(actor);
    return { still, camera: camera({ renderer }) };
  },
  wideLines({ renderer }) {
    const n = 200;
    const poly = randomPoints(n * 2);
    const lines = new Uint32Array(n * 3);
    for (let i = 0; i < n; i++) lines.set([2, 2 * i, 2 * i + 1], i * 3);
    poly.setLines(vtkCellArray.newInstance({ values: lines }));
    const mapper = vtkMapper.newInstance();
    mapper.setInputData(poly);
    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    actor.getProperty().setLineWidth(4);
    renderer.addActor(actor);
    return { still, camera: camera({ renderer }) };
  },
  resize({ renderer, view }) {
    const { actor } = meshActor(20);
    renderer.addActor(actor);
    return { size: (i) => view.setSize(64 + (i % 2) * 8, 64) };
  },
  pick({ renderer, view }) {
    for (let i = 0; i < 40; i++) {
      const { actor } = meshActor(8, false);
      actor.setPosition(i % 8, Math.floor(i / 8), 0);
      renderer.addActor(actor);
    }
    const selector = view.getSelector();
    return {
      pick: {
        async run() {
          const data = await selector.getSourceDataAsync(renderer, 0, 0, 40, 40);
          data?.generateSelection?.(0, 0, 40, 40);
        },
      },
    };
  },
  splats({ renderer }) {
    // Blended Gaussian splats, unsorted: the draw cost
    const vtkPointGaussianMapper = find('PointGaussianMapper');
    if (!vtkPointGaussianMapper) return null;
    const mapper = vtkPointGaussianMapper.newInstance({ scaleFactor: 0.05, emissive: false });
    mapper.setInputData(pointCloud(POINTS));
    mapper.setOpacityArray('v');
    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    renderer.addActor(actor);
    return { still, camera: camera({ renderer }), scale: (i) => mapper.setScaleFactor(0.05 + (i % 10) / 1000) };
  },
  sprites({ renderer }) {
    const vtkPointSpriteMapper = find('PointSpriteMapper');
    if (!vtkPointSpriteMapper) return null;
    const mapper = vtkPointSpriteMapper.newInstance({ circle: true });
    mapper.setInputData(pointCloud(POINTS));
    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    actor.getProperty().setPointSize(4);
    renderer.addActor(actor);
    return { still, camera: camera({ renderer }) };
  },
  gaussians: (v) => gaussians(v, {}),
  gaussiansPower: (v) => (API === 'WebGPU' ? gaussians(v, { usePowerOpacity: true }) : null),
  gaussiansDilated: (v) => (API === 'WebGPU' ? gaussians(v, { screenDilation: 0.3, alphaCutoff: 1 / 255 }) : null),
  fixedPoints: (v) => (API === 'WebGPU' ? gaussians(v, { scaleFactor: 0, opacityArray: null, scaleArray: null, rotationArray: null, anisotropic: false, pointOrder: null }) : null),
  gaussianPages({ renderer, view }) {
    // Streamed pages with harmonics that the GPU sorts
    const mapper = API === 'WebGPU' && pageStorage ? gaussianMapper({ pointOrder: null }) : null;
    if (!mapper) return null;
    const { default: vtkPages, packGaussianTuples, packGaussianHarmonics } = pageStorage;
    const pageTupleCount = 4096;
    const pageCount = Math.ceil(POINTS / pageTupleCount);
    const poly = mapper.getInputData();
    const data = (name) => poly.getPointData().getArrayByName(name).getData();
    const positions = poly.getPoints().getData();
    const storage = vtkPages.newInstance({ pageTupleCount, pageCount, harmonicDegree: 1 });
    const tuplesOf = (page) => {
      const from = page * pageTupleCount;
      const to = Math.min(POINTS, from + pageTupleCount);
      const part = (array, components) => Float32Array.from(array.subarray(from * components, to * components));
      return packGaussianTuples({
        count: to - from,
        positions: part(positions, 3),
        scales: part(data('scale'), 3),
        rotations: part(data('rotation'), 4),
        opacities: part(data('opacity'), 1),
        colors: Float32Array.from({ length: 4 * (to - from) }, (_, i) => (i % 7) / 7),
      });
    };
    const harmonicsOf = (page) => {
      const count = Math.min(POINTS, (page + 1) * pageTupleCount) - page * pageTupleCount;
      return packGaussianHarmonics({ count, degree: 1, coefficients: Float32Array.from({ length: 9 * count }, (_, i) => ((i % 11) - 5) / 20) });
    };
    const tuples = tuplesOf(0);
    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    renderer.addActor(actor);
    const forwardPass = find('ForwardPass').newInstance();
    forwardPass.setTranslucentPass(find('SourceOverTranslucentPass').newInstance());
    view.setRenderPasses([forwardPass]);
    return {
      [PREPARE]() {
        storage.attachDevice(view.getDevice());
        const ranges = [];
        for (let page = 0; page < pageCount; page++) {
          storage.allocatePage();
          const part = tuplesOf(page);
          storage.writeTuples(page, 0, part);
          storage.writeHarmonics(page, 0, harmonicsOf(page));
          ranges.push(page, 0, part.length / 16);
        }
        mapper.setPreparedPointPages({ storage, ranges: Uint32Array.from(ranges), gpuSort: { keyBits: 16 } });
      },
      still,
      camera: camera({ renderer }),
      stream: () => storage.writeTuples(0, 0, tuples),
    };
  },
  eyeDome({ renderer, view }) {
    const vtkPointSpriteMapper = find('PointSpriteMapper');
    const vtkWebGPUEDLPass = find('EDLPass');
    if (API !== 'WebGPU' || !vtkPointSpriteMapper || !vtkWebGPUEDLPass) return null;
    const mapper = vtkPointSpriteMapper.newInstance({ circle: true });
    mapper.setInputData(pointCloud(POINTS));
    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    actor.getProperty().setPointSize(4);
    renderer.addActor(actor);
    const forwardPass = find('ForwardPass').newInstance();
    forwardPass.setPostOpaquePasses(renderer, [vtkWebGPUEDLPass.newInstance()]);
    view.setRenderPasses([forwardPass]);
    return { still, camera: camera({ renderer }) };
  },
  views({ renderer, renderWindow }) {
    // VolView's layout: child windows in one context, slices of one image.
    if (API === 'WebGPU') return null;
    const dims = [128, 128, 40];
    const image = ct(dims);
    const children = [0, 1, 2, 3].map((k) => {
      const child = vtkRenderWindow.newInstance();
      const childRenderer = vtkRenderer.newInstance();
      child.addRenderer(childRenderer);
      renderWindow.addRenderWindow(child);
      const childView = renderWindow.getViews()[0].addMissingNode?.(child);
      childView?.setSize(64, 64);
      const { mapper, actor } = sliceActor(image);
      mapper.setKSlice(5 * k);
      childRenderer.addActor(actor);
      childRenderer.resetCamera();
      return { child, childView, mapper, actor };
    });
    renderer.setBackground(0, 0, 0);
    return {
      still,
      scroll: (i) => children[i % 4].mapper.setKSlice(i % dims[2]),
      renderChildren: { run: () => children.forEach(({ childView }) => childView?.traverseAllPasses()) },
    };
  },
};

const round = (x) => Math.round(x * 1000) / 1000;

async function start(v, edits) {
  if (API !== 'WebGPU') return;
  v.view.initialize();
  for (let i = 0; !v.view.getDevice(); i++) {
    if (i > 12000) throw new Error('WebGPU gives no device');
    await new Promise((r) => setTimeout(r, 5));
  }
  await new Promise((r) => setTimeout(r, 20));
  edits[PREPARE]?.();
}
function close(v) {
  v.interactor.delete();
  v.renderWindow.delete();
  v.view.delete();
  v.container.remove();
}

async function runScene(name, size, frames, counting) {
  const v = createView(size);
  const result = {};
  try {
    const edits = scenes[name](v);
    if (!edits) return null;
    await start(v, edits);
    v.renderer.resetCamera();
    if (counting) takeCounts(1);
    const t0 = performance.now();
    v.renderWindow.render();
    const t1 = performance.now();
    await finish(v.view);
    result.first = counting ? takeCounts(1) : { cpu: t1 - t0, total: performance.now() - t0 };
    for (let i = 0; i < 5; i++) v.renderWindow.render();
    await finish(v.view);
    for (const [phase, edit] of STEPS ? Object.entries(edits) : []) {
      const run = edit.run ?? ((i) => {
        edit(i);
        v.renderWindow.render();
      });
      // warm up, so that both trees are measured with optimized code
      for (let i = 0; i < frames; i++) await run(i);
      await finish(v.view);
      if (counting) {
        takeCounts(1);
        for (let i = 0; i < frames; i++) await run(i);
        result[phase] = takeCounts(frames);
        await finish(v.view);
        takeCounts(1);
      } else {
        // Batches short enough not to wait for the GPU inside render(). The best
        // batch is the least disturbed one.
        const cpu = [];
        const total = [];
        const begin = performance.now();
        do {
          const start = performance.now();
          for (let i = 0; i < frames; i++) {
            if (edit.run) await run(i);
            else run(i);
          }
          const mid = performance.now();
          await finish(v.view);
          cpu.push((mid - start) / frames);
          total.push((performance.now() - start) / frames);
        } while (cpu.length < 3 || (cpu.length < BATCHES && performance.now() - begin < 400));
        result[phase] = { cpu: Math.min(...cpu), total: Math.min(...total) };
      }
    }
  } finally {
    close(v);
  }
  return result;
}

// The first frame, and the frame after a few edits of every kind, as PNG data URLs.
async function takePictures(name, size) {
  window.restartRandom();
  const v = createView(size);
  try {
    const edits = scenes[name](v);
    if (!edits) return null;
    await start(v, edits);
    const shot = async () => {
      const image = v.view.captureNextImage('image/png');
      v.renderWindow.render();
      return image;
    };
    v.renderer.resetCamera();
    const pictures = { first: await shot() };
    for (const edit of Object.values(edits)) {
      for (let i = 0; i < 3; i++) {
        if (edit.run) await edit.run(i);
        else {
          edit(i);
          v.renderWindow.render();
        }
      }
    }
    await finish(v.view);
    v.renderer.resetCamera();
    pictures.edited = await shot();
    return pictures;
  } finally {
    close(v);
  }
}

export const sceneNames = Object.keys(scenes);

export async function runAll({ api, names, rounds, size, frames, points, steps, pictures, progress }) {
  API = api;
  POINTS = points;
  STEPS = steps;
  const out = { api, scenes: {}, pictures: {} };
  for (const name of names) {
    progress(name);
    try {
      const small = [];
      const large = [];
      for (let r = 0; r < rounds; r++) {
        const s = await runScene(name, 64, 30, false);
        if (!s) break;
        small.push(s);
        large.push(await runScene(name, size, frames, false));
      }
      if (small.length) {
        patch();
        const c = await runScene(name, 64, 20, true);
        unpatch();
        const phases = {};
        Object.keys(small[0]).forEach((p) => {
          phases[p] = {
            cpu: round(Math.min(...small.map((s) => s[p].cpu))),
            total: round(Math.min(...large.map((s) => s[p].total))),
            counts: c[p],
          };
        });
        out.scenes[name] = phases;
      }
      if (pictures) out.pictures[name] = await takePictures(name, 400);
    } catch (e) {
      unpatch();
      out.scenes[name] = { error: String(e?.stack ?? e).slice(0, 400) };
    }
  }
  return out;
}

// ------------------------------------------------------------- for times.html
// Views that the page draws batch by batch, so that several builds take turns.
const drop = (v) => {
  const gl = API === 'WebGL' ? v.view.getContext() : null;
  close(v);
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
};

async function openView({ api, name, size, points }) {
  API = api;
  POINTS = points;
  const v = createView(size);
  const edits = scenes[name](v);
  if (!edits) {
    drop(v);
    return null;
  }
  try {
    await start(v, edits);
  } catch (error) {
    drop(v);
    throw error;
  }
  v.renderer.resetCamera();
  return { v, edits };
}

export async function firstFrame(options) {
  const opened = await openView(options);
  if (!opened) return null;
  const { v } = opened;
  try {
    const t0 = performance.now();
    v.renderWindow.render();
    const t1 = performance.now();
    await finish(v.view);
    return [t1 - t0, performance.now() - t0];
  } finally {
    drop(v);
  }
}

export async function openScene(options) {
  const opened = await openView(options);
  if (!opened) return null;
  const { v, edits } = opened;
  for (let i = 0; i < 6; i++) v.renderWindow.render();
  await finish(v.view);
  return {
    phases: Object.keys(edits),
    async batch(phase, frames) {
      const edit = edits[phase];
      const begin = performance.now();
      if (edit.run) for (let i = 0; i < frames; i++) await edit.run(i);
      else
        for (let i = 0; i < frames; i++) {
          edit(i);
          v.renderWindow.render();
        }
      const mid = performance.now();
      await finish(v.view);
      return [(mid - begin) / frames, (performance.now() - begin) / frames];
    },
    close: () => drop(v),
  };
}
