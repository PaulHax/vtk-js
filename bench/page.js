// One vtk.js tree in an iframe of index.html. Results go to the parent window.
import { runAll, sceneNames } from './scenes';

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
const names = query.get('scenes')?.split(',').filter(Boolean) ?? sceneNames;
const send = (message) => window.parent.postMessage(message, '*');

runAll({
  api: query.get('api') === 'webgpu' ? 'WebGPU' : 'WebGL',
  names,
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
