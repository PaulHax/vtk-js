// Runs the tests of a vtk.js checkout on a real GPU: full Chromium in the new
// headless mode, because the headless shell of Playwright has no WebGPU adapter
// on Windows. In the checkout:
//
//   TREE=. WEBGPU=1 NO_WEBGL=1 npx vitest run --config <this file> [tests]
//
// Without WEBGPU and NO_WEBGL it runs the WebGL tests. With two GPUs, GPU=intel
// takes the integrated one and GPU=nvidia, the default, the other one.
import path from 'node:path';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const tree = path.resolve(process.env.TREE ?? '.');
const load = (file) => import(pathToFileURL(file).href);
const base = await load(
  ['vitest.config.mjs', 'vitest.config.js']
    .map((name) => path.join(tree, name))
    .find(existsSync)
);
const { playwright } = await load(
  createRequire(path.join(tree, 'package.json')).resolve(
    '@vitest/browser-playwright'
  )
);
const power = {
  nvidia: ['--force_high_performance_gpu', '--use-webgpu-power-preference=force-high-performance'],
  intel: ['--force_low_power_gpu', '--use-webgpu-power-preference=force-low-power'],
}[process.env.GPU ?? 'nvidia'];
const args = [
  '--enable-gpu',
  '--ignore-gpu-blocklist',
  '--disable-software-rasterizer',
  '--enable-unsafe-webgpu',
  ...power,
];

export default {
  ...base.default,
  root: tree,
  test: {
    ...base.default.test,
    browser: {
      ...base.default.test.browser,
      provider: playwright({ launchOptions: { channel: 'chromium', args } }),
    },
  },
};
