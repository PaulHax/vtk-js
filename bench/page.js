// One vtk.js tree in an iframe of index.html or times.html. Results go to the parent window.
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import * as bench from './scenes';
import * as volumes from './volumes';

const startOfStamps = Math.random();

// Volumes jitter their rays with random numbers, so every picture starts with the same ones.
let seed = 1;
Math.random = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
window.restartRandom = () => {
  seed = 1;
};

const query = new URLSearchParams(window.location.search);
const send = (message) => window.parent.postMessage(message, '*');

if (query.has('turns')) {
  // times.html draws the scenes itself. Kitware master writes a time stamp into some shaders. A random start of the
  // stamps, as in a real session, keeps the shader cache of the browser from knowing them from an earlier run.
  const clock = vtkPolyData.newInstance();
  for (let i = Math.floor(startOfStamps * 1e6); i > 0; i--) clock.modified();
  window.bench = bench;
  send({ ready: query.get('turns') });
} else {
  const { runAll, sceneNames } = query.get('set') === 'volumes' ? volumes : bench;
  runAll({
    api: query.get('api') === 'webgpu' ? 'WebGPU' : 'WebGL',
    names: query.get('scenes')?.split(',').filter(Boolean) ?? sceneNames,
    rounds: Number(query.get('rounds') ?? 2),
    size: Number(query.get('size') ?? 1200),
    frames: Number(query.get('frames') ?? 20),
    points: Number(query.get('points') ?? 300000),
    steps: query.get('steps') !== '0',
    pictures: query.get('pictures') !== '0',
    progress: (scene) => send({ progress: scene }),
  }).then(
    (result) => send({ result }),
    (error) => send({ error: String(error?.stack ?? error) })
  );
}
