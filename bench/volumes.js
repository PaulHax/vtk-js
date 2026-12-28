// More scenes that index.html only compares: volumes, and edits of spheres, sticks, lines and lights. page.html
// runs them for one vtk.js tree with ?set=volumes.
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import 'vtk.js/Sources/Rendering/Profiles/All';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkCellArray from 'vtk.js/Sources/Common/Core/CellArray';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkCubeSource from 'vtk.js/Sources/Filters/Sources/CubeSource';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageMapper from 'vtk.js/Sources/Rendering/Core/ImageMapper';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkLight from 'vtk.js/Sources/Rendering/Core/Light';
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

let API = 'WebGL';
const SIZE = 400;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createView(size = SIZE) {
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
  interactor.initialize();
  return { container, renderWindow, renderer, view, interactor };
}
async function start(v) {
  if (API !== 'WebGPU') return;
  v.view.initialize();
  for (let i = 0; !v.view.getDevice(); i++) {
    if (i > 12000) throw new Error('WebGPU gives no device');
    await sleep(5);
  }
  await sleep(20);
}

// A big ball, a small one toward +x +y +z and a box toward -x: every flip or shift shows.
function shape(x, y, z) {
  const ball = 1000 * Math.exp(-((x * x + y * y + z * z) * 4));
  const small = 1000 * Math.exp(-((x - 0.55) ** 2 + (y - 0.5) ** 2 + (z - 0.4) ** 2) * 30);
  const box = x < -0.55 && x > -0.85 && Math.abs(y + 0.3) < 0.25 && Math.abs(z) < 0.5 ? 700 : 0;
  return Math.max(ball, small, box);
}
function ballImage(dims = [64, 64, 48], { spacing = [1, 1, 1.4], extentStart, Type = Int16Array, scale = 1, shift = 0, components = 1, fn = shape } = {}) {
  const [nx, ny, nz] = dims;
  const values = new Type(nx * ny * nz * components);
  let i = 0;
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++)
        for (let c = 0; c < components; c++)
          values[i++] = fn((2 * x) / (nx - 1) - 1, (2 * y) / (ny - 1) - 1, (2 * z) / (nz - 1) - 1, c) * scale + shift;
  const image = vtkImageData.newInstance();
  if (extentStart) image.setExtent(...extentStart.flatMap((s, k) => [s, s + dims[k] - 1]));
  else image.setDimensions(...dims);
  image.setSpacing(...spacing);
  image.getPointData().setScalars(vtkDataArray.newInstance({ name: 's', values, numberOfComponents: components }));
  return image;
}
function colors(scale = 1) {
  const f = vtkColorTransferFunction.newInstance();
  [[0, 0, 0, 0.4], [250, 0, 0.6, 1], [500, 1, 0.8, 0], [1000, 1, 0.1, 0.1]].forEach(([x, r, g, b]) => f.addRGBPoint(x * scale, r, g, b));
  return f;
}
function opacities(max = 0.25, scale = 1) {
  const f = vtkPiecewiseFunction.newInstance();
  [[0, 0], [150, 0], [400, max / 2], [1000, max]].forEach(([x, y]) => f.addPoint(x * scale, y));
  return f;
}
function volumeActor(image, { max = 0.25, scale = 1, sample = 0.7 } = {}) {
  const mapper = vtkVolumeMapper.newInstance();
  mapper.setInputData(image);
  mapper.setSampleDistance(sample);
  mapper.setAutoAdjustSampleDistances(false);
  const actor = vtkVolume.newInstance();
  actor.setMapper(mapper);
  const property = actor.getProperty();
  property.setRGBTransferFunction(0, colors(scale));
  property.setScalarOpacity(0, opacities(max, scale));
  property.setScalarOpacityUnitDistance(0, 2);
  property.setInterpolationTypeToLinear();
  return { mapper, actor, property, image };
}
function sourceActor(source, color = [1, 1, 1]) {
  const mapper = vtkMapper.newInstance();
  mapper.setInputConnection(source.getOutputPort());
  const actor = vtkActor.newInstance();
  actor.setMapper(mapper);
  actor.getProperty().setColor(...color);
  return actor;
}
const sphere = (center, radius, color) => sourceActor(vtkSphereSource.newInstance({ center, radius, thetaResolution: 40, phiResolution: 40 }), color);
function sliceActor(image, axis, index) {
  const mapper = vtkImageMapper.newInstance();
  mapper.setInputData(image);
  mapper[`set${axis}Slice`](index);
  const actor = vtkImageSlice.newInstance();
  actor.setMapper(mapper);
  actor.getProperty().setColorWindow(1000);
  actor.getProperty().setColorLevel(500);
  return { mapper, actor };
}
const aim = (renderer, azimuth = 30, elevation = 25) => {
  renderer.resetCamera();
  renderer.getActiveCamera().azimuth(azimuth);
  renderer.getActiveCamera().elevation(elevation);
  renderer.resetCameraClippingRange();
};
function sceneLight(position, focal = [0, 0, 0]) {
  const light = vtkLight.newInstance({ positional: false, intensity: 1 });
  light.setLightTypeToSceneLight();
  light.setPosition(...position);
  light.setFocalPoint(...focal);
  return light;
}

const scenes = {
  async volSlices(v, shot) {
    const image = ballImage();
    const { actor } = volumeActor(image);
    v.renderer.addVolume(actor);
    const slices = [['I', 20], ['J', 40], ['K', 24]].map(([axis, k]) => sliceActor(image, axis, k));
    slices.forEach((s) => v.renderer.addActor(s.actor));
    aim(v.renderer);
    await shot('first');
    slices[0].mapper.setISlice(45);
    slices[2].mapper.setKSlice(10);
    await shot('scrolled');
    const plane = vtkPlane.newInstance({ normal: [0.4, 0.5, 0.77], origin: image.getCenter() });
    const reslice = vtkImageResliceMapper.newInstance();
    reslice.setInputData(image);
    reslice.setSlicePlane(plane);
    const oblique = vtkImageSlice.newInstance();
    oblique.setMapper(reslice);
    oblique.getProperty().setColorWindow(1000);
    oblique.getProperty().setColorLevel(500);
    slices.forEach((s) => v.renderer.removeActor(s.actor));
    v.renderer.addActor(oblique);
    await shot('reslice');
  },
  async volTwoRenderers(v, shot) {
    const left = volumeActor(ballImage());
    v.renderer.setViewport(0, 0, 0.5, 1);
    v.renderer.addVolume(left.actor);
    v.renderer.addActor(sphere([50, 20, 30], 9, [0, 1, 0]));
    const other = vtkRenderer.newInstance({ background: [0.3, 0.2, 0.1] });
    other.setViewport(0.5, 0.25, 1, 1);
    v.renderWindow.addRenderer(other);
    const right = volumeActor(ballImage([40, 40, 40]), { max: 0.6 });
    other.addVolume(right.actor);
    other.addActor(sphere([12, 25, 40], 7, [1, 1, 0]));
    aim(v.renderer);
    aim(other, -40, 10);
    await shot('first');
    other.getActiveCamera().azimuth(60);
    other.resetCameraClippingRange();
    left.property.setScalarOpacity(0, opacities(0.6));
    await shot('edited');
  },
  async volStream(v, shot) {
    const dims = [64, 64, 48];
    const target = ballImage(dims).getPointData().getScalars().getData();
    const image = ballImage(dims, { fn: () => 0 });
    const { actor } = volumeActor(image);
    v.renderer.addVolume(actor);
    aim(v.renderer);
    await shot('empty');
    const scalars = image.getPointData().getScalars();
    for (let k = 0; k < dims[2]; k += 8) {
      const [a, b] = [k * dims[0] * dims[1], (k + 8) * dims[0] * dims[1]];
      scalars.getData().set(target.subarray(a, b), a);
      actor.getProperty().setUpdatedExtents([[0, dims[0] - 1, 0, dims[1] - 1, k, k + 7]]);
      scalars.dataChange?.();
      scalars.modified();
      image.modified();
      v.renderWindow.render();
      if (k === 16) await shot('half');
    }
    await shot('streamed');
    v.renderer.removeVolume(actor);
    v.renderer.addVolume(volumeActor(ballImage(dims)).actor);
    await shot('whole');
  },
  async volLight(v, shot) {
    const { actor, property } = volumeActor(ballImage(), { max: 0.9 });
    property.setShade(true);
    property.setAmbient(0.1);
    property.setDiffuse(0.9);
    property.setSpecular(0.3);
    v.renderer.addVolume(actor);
    v.renderer.addActor(sphere([50, 10, 60], 8, [1, 1, 1]));
    aim(v.renderer);
    await shot('default');
    v.renderer.removeAllLights();
    const light = sceneLight([100, 0, 0]);
    v.renderer.addLight(light);
    await shot('fromX');
    // A quarter turn around z: the light comes from +y
    light.setTransformMatrix([0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    await shot('turned');
    v.renderer.removeAllLights();
    v.renderer.addLight(sceneLight([0, 100, 0]));
    await shot('fromY');
  },
  async volRelease(v, shot) {
    const { actor } = volumeActor(ballImage());
    v.renderer.addVolume(actor);
    v.renderer.addActor(sphere([50, 10, 60], 8, [1, 1, 1]));
    aim(v.renderer);
    await shot('before');
    v.view.releaseGraphicsResources();
    await start(v);
    v.renderWindow.render();
    await sleep(100);
    await shot('after');
    actor.getProperty().setScalarOpacity(0, opacities(0.6));
    await shot('edited');
  },
  async volInteract(v, shot) {
    const { actor, mapper } = volumeActor(ballImage());
    mapper.setInitialInteractionScale(4);
    mapper.setImageSampleDistance(2);
    v.renderer.addVolume(actor);
    v.renderer.addActor(sphere([50, 10, 60], 8, [1, 1, 1]));
    aim(v.renderer);
    await shot('still');
    v.interactor.requestAnimation('test');
    await sleep(200);
    await shot('moving');
    v.interactor.cancelAnimation('test');
    await sleep(100);
    await shot('stillAgain');
  },
  async volModes(v, shot) {
    const { actor, mapper, property } = volumeActor(ballImage(), { max: 0.8 });
    v.renderer.addVolume(actor);
    aim(v.renderer);
    for (const mode of ['Composite', 'MaximumIntensity', 'MinimumIntensity', 'AverageIntensity', 'AdditiveIntensity', 'RadonTransform']) {
      mapper[`setBlendModeTo${mode}`]();
      if (mode === 'AverageIntensity') property.setIpScalarRange(0, 1);
      await shot(mode);
    }
  },
  async volComponents(v, shot) {
    const two = volumeActor(ballImage([48, 48, 48], { components: 2, fn: (x, y, z, c) => (c ? shape(-x, z, y) : shape(x, y, z)) }));
    two.property.setRGBTransferFunction(1, colors(1.5));
    two.property.setScalarOpacity(1, opacities(0.4));
    two.property.setScalarOpacityUnitDistance(1, 2);
    v.renderer.addVolume(two.actor);
    aim(v.renderer);
    await shot('independent2');
    v.renderer.removeVolume(two.actor);
    const rgba = volumeActor(ballImage([48, 48, 48], { Type: Uint8Array, components: 4, fn: (x, y, z, c) => (c === 3 ? shape(x, y, z) / 4 : 127 + 127 * [x, y, z][c]) }));
    rgba.property.setIndependentComponents(false);
    rgba.property.setScalarOpacity(0, opacities(0.6, 0.25));
    v.renderer.addVolume(rgba.actor);
    await shot('rgba');
  },
  async volMulti(v, shot) {
    const a = volumeActor(ballImage());
    const b = volumeActor(ballImage([40, 40, 40]), { max: 0.5 });
    b.actor.setPosition(30, 20, 25);
    b.actor.rotateY(30);
    b.actor.setScale(0.8, 1, 1.2);
    v.renderer.addVolume(a.actor);
    v.renderer.addVolume(b.actor);
    v.renderer.addActor(sphere([40, 30, 30], 10, [0, 1, 0]));
    aim(v.renderer);
    await shot('two');
    b.actor.setVisibility(false);
    await shot('hidden');
    b.actor.setVisibility(true);
    await shot('shown');
    v.renderer.removeVolume(a.actor);
    await shot('removed');
  },
  async linesInside(v, shot) {
    // 200 lines around the camera, many of them cross its plane
    let seed = 7;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const n = 200;
    const poly = vtkPolyData.newInstance();
    poly.getPoints().setData(Float32Array.from({ length: n * 6 }, () => 20 * random() - 10), 3);
    poly.setLines(vtkCellArray.newInstance({ values: Uint32Array.from({ length: n * 3 }, (_, i) => (i % 3 === 0 ? 2 : 2 * Math.floor(i / 3) + (i % 3) - 1)) }));
    const mapper = vtkMapper.newInstance();
    mapper.setInputData(poly);
    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    actor.getProperty().setLighting(false);
    v.renderer.addActor(actor);
    const camera = v.renderer.getActiveCamera();
    for (const width of [1, 4, 12]) {
      actor.getProperty().setLineWidth(width);
      for (const [name, focal, up] of [['back', [0, 0, 0], [0, 1, 0]], ['side', [5, 1, 3], [0, 1, 0]], ['down', [0.5, -5, 1.1], [0, 0, 1]]]) {
        camera.setPosition(0, 0, 1);
        camera.setFocalPoint(...focal);
        camera.setViewUp(...up);
        camera.setViewAngle(60);
        camera.setClippingRange(0.01, 100);
        await shot(`${name}${width}`);
      }
    }
  },
  async volInputs(v, shot) {
    // One volume mapper with two inputs, each with a property of its own
    const make = (max) => {
      const a = volumeActor(ballImage(), { max });
      const b = volumeActor(ballImage(), { max: max / 2 });
      const second = ballImage();
      const data = second.getPointData().getScalars().getData();
      for (let i = 0; i < data.length / 2; i++) data[i] = 0;
      second.getPointData().getScalars().setData(data);
      a.mapper.addInputData(second);
      a.actor.setProperties([a.property, b.property]);
      return a;
    };
    for (const max of [0.25, 1]) {
      const a = make(max);
      v.renderer.addVolume(a.actor);
      aim(v.renderer);
      await shot(`opacity${max}`);
      a.property.setComponentWeight(0, 0.5);
      await shot(`weight${max}`);
      a.mapper.setInputData(null, 1);
      await shot(`one${max}`);
      v.renderer.removeVolume(a.actor);
    }
  },
  async volMany(v, shot) {
    // More volumes than one draw can sample: with a small texture limit, five volumes need three groups
    const handle = v.view.getDevice?.()?.getHandle();
    if (handle) {
      const limits = {};
      for (const name in handle.limits) limits[name] = handle.limits[name];
      Object.defineProperty(handle, 'limits', { value: { ...limits, maxSampledTexturesPerShaderStage: 7 } });
    }
    for (let i = 0; i < 5; i++) {
      const { actor } = volumeActor(ballImage([16, 16, 16], { spacing: [1, 1, 1], scale: 1 + i / 1000 }), { max: 0.8 });
      actor.setPosition((i % 3) * 9, Math.floor(i / 3) * 9, (i % 3) * 8);
      v.renderer.addVolume(actor);
    }
    aim(v.renderer, 20, 15);
    await shot('first');
  },
  async volOblique(v, shot) {
    const image = ballImage([48, 64, 32], { spacing: [1.3, 0.7, 2.1] });
    image.setOrigin(100, -50, 20);
    const [c, s] = [Math.cos(0.5), Math.sin(0.5)];
    image.setDirection(c, s, 0, -s, c, 0, 0, 0, 1);
    const { actor } = volumeActor(image);
    v.renderer.addVolume(actor);
    aim(v.renderer);
    await shot('direction');
    actor.rotateX(35);
    actor.setScale(1, 1.5, 0.6);
    actor.setPosition(5, 9, -20);
    aim(v.renderer, 10, 5);
    await shot('actor');
    v.renderer.getActiveCamera().setParallelProjection(true);
    v.renderer.resetCamera();
    await shot('parallel');
  },
  async volClip(v, shot) {
    const { actor, mapper, image } = volumeActor(ballImage(), { max: 0.6 });
    v.renderer.addVolume(actor);
    aim(v.renderer);
    mapper.addClippingPlane(vtkPlane.newInstance({ origin: image.getCenter(), normal: [1, 0, 0.3] }));
    await shot('one');
    mapper.addClippingPlane(vtkPlane.newInstance({ origin: image.getCenter(), normal: [0, -1, 0] }));
    await shot('two');
    mapper.removeAllClippingPlanes();
    await shot('none');
  },
  async volMesh(v, shot) {
    const { actor, image } = volumeActor(ballImage());
    v.renderer.addVolume(actor);
    const cube = sourceActor(vtkCubeSource.newInstance({ xLength: 80, yLength: 12, zLength: 12, center: image.getCenter() }), [0.9, 0.9, 0.9]);
    v.renderer.addActor(cube);
    aim(v.renderer);
    await shot('opaque');
    cube.getProperty().setOpacity(0.5);
    await shot('translucent');
    cube.getProperty().setRepresentationToWireframe();
    cube.getProperty().setOpacity(1);
    await shot('wireframe');
  },
  async volExtent(v, shot) {
    const { actor } = volumeActor(ballImage([64, 64, 48], { extentStart: [10, 20, 5] }));
    v.renderer.addVolume(actor);
    aim(v.renderer);
    await shot('first');
  },
  async volShading(v, shot) {
    const { actor, property } = volumeActor(ballImage(), { max: 0.9 });
    property.setShade(true);
    property.setAmbient(0.2);
    property.setDiffuse(0.8);
    property.setSpecular(0.4);
    property.setSpecularPower(20);
    v.renderer.addVolume(actor);
    aim(v.renderer);
    await shot('shade');
    property.setUseGradientOpacity(0, true);
    property.setGradientOpacityMinimumValue(0, 2);
    property.setGradientOpacityMaximumValue(0, 60);
    property.setGradientOpacityMinimumOpacity(0, 0);
    property.setGradientOpacityMaximumOpacity(0, 1);
    await shot('gradient');
    property.setUseGradientOpacity(0, false);
    property.setLocalAmbientOcclusion(true);
    property.setLAOKernelSize(8);
    property.setLAOKernelRadius(6);
    await shot('occlusion');
    property.setLocalAmbientOcclusion(false);
    v.renderer.removeAllLights();
    const light = vtkLight.newInstance({ positional: true, coneAngle: 40, intensity: 1 });
    light.setLightTypeToSceneLight();
    light.setPosition(150, 150, 150);
    light.setFocalPoint(32, 32, 32);
    v.renderer.addLight(light);
    property.setGlobalIlluminationReach(0.6);
    property.setVolumetricScatteringBlending(0.5);
    await shot('scattering');
  },
  async volResize(v, shot) {
    const { actor } = volumeActor(ballImage());
    v.renderer.addVolume(actor);
    v.renderer.addActor(sphere([50, 10, 60], 8, [1, 1, 1]));
    aim(v.renderer);
    await shot('first');
    v.view.setSize(300, 200);
    await shot('small');
    v.view.setSize(SIZE, SIZE);
    await shot('back');
  },
  async volInside(v, shot) {
    const { actor } = volumeActor(ballImage());
    v.renderer.addVolume(actor);
    aim(v.renderer);
    const camera = v.renderer.getActiveCamera();
    camera.setPosition(32, 32, 50);
    camera.setFocalPoint(32, 32, 0);
    camera.setClippingRange(0.5, 200);
    await shot('first');
  },
  async volTypes(v, shot) {
    for (const [name, Type, scale, shift] of [['uint8', Uint8Array, 0.25, 0], ['uint16', Uint16Array, 30, 0], ['float32', Float32Array, 0.001, 0], ['int16neg', Int16Array, 1, -500]]) {
      const { actor, property } = volumeActor(ballImage([48, 48, 48], { Type, scale, shift }), { scale });
      if (shift) {
        const f = vtkPiecewiseFunction.newInstance();
        [[-500, 0], [-350, 0], [-100, 0.12], [500, 0.25]].forEach(([x, y]) => f.addPoint(x, y));
        property.setScalarOpacity(0, f);
      }
      v.renderer.addVolume(actor);
      aim(v.renderer);
      await shot(name);
      v.renderer.removeVolume(actor);
    }
  },
  async sphereEdits(v, shot) {
    const poly = vtkPolyData.newInstance();
    poly.getPoints().setData(Float32Array.from([0, 0, 0, 3, 0, 0, 0, 3, 0, 3, 3, 1]), 3);
    const mapper = vtkSphereMapper.newInstance();
    mapper.setInputData(poly);
    mapper.setRadius(0.5);
    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    v.renderer.addActor(actor);
    v.renderer.resetCamera([-2, 5, -2, 5, -2, 3]);
    await shot('radius05');
    mapper.setRadius(1.2);
    await shot('radius12');
    actor.getProperty().setColor(1, 0, 0);
    await shot('red');
  },
  async stickEdits(v, shot) {
    const poly = vtkPolyData.newInstance();
    poly.getPoints().setData(Float32Array.from([0, 0, 0, 3, 0, 0, 0, 3, 0, 3, 3, 1]), 3);
    poly.getPointData().addArray(vtkDataArray.newInstance({ name: 'o', values: Float32Array.from([1, 0, 0, 0, 1, 0, 0.7, 0.7, 0, 0.5, 0.5, 0.7]), numberOfComponents: 3 }));
    const mapper = vtkStickMapper.newInstance();
    mapper.setInputData(poly);
    mapper.setOrientationArray('o');
    mapper.setRadius(0.2);
    mapper.setLength(1);
    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    v.renderer.addActor(actor);
    v.renderer.resetCamera([-2, 5, -2, 5, -2, 3]);
    await shot('first');
    mapper.setLength(2);
    await shot('longer');
    mapper.setRadius(0.5);
    await shot('thicker');
  },
  async meshLight(v, shot) {
    v.renderer.addActor(sphere([0, 0, 0], 10, [1, 1, 1]));
    v.renderer.resetCamera();
    v.renderer.removeAllLights();
    const light = sceneLight([100, 0, 0]);
    v.renderer.addLight(light);
    await shot('fromX');
    light.setTransformMatrix([0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    await shot('turned');
    v.renderer.removeAllLights();
    v.renderer.addLight(sceneLight([0, 100, 0]));
    await shot('fromY');
  },
};

export const sceneNames = Object.keys(scenes);

export async function runAll({ api, names, progress }) {
  API = api;
  const out = { api, scenes: {}, pictures: {} };
  for (const name of names) {
    progress(name);
    window.restartRandom();
    const v = createView();
    const pictures = {};
    out.pictures[name] = pictures;
    try {
      await start(v);
      const shot = async (label) => {
        const image = v.view.captureNextImage('image/png');
        v.renderWindow.render();
        pictures[label] = await image;
      };
      await scenes[name](v, shot);
    } catch (e) {
      out.scenes[name] = { error: String(e?.stack ?? e).slice(0, 400) };
    } finally {
      v.interactor.delete();
      v.renderWindow.delete();
      v.view.delete();
      v.container.remove();
    }
  }
  return out;
}
