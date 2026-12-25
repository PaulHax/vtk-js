// Builds page.html against one vtk.js checkout: VTK_TREE=<checkout> BENCH_OUT=<directory>
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const tree = path.resolve(process.env.VTK_TREE);
const { createVtkPlugins } = await import(
  pathToFileURL(path.join(tree, 'Utilities/build/plugins.mjs')).href
);

export default {
  root: import.meta.dirname,
  base: './',
  logLevel: 'warn',
  cacheDir: path.join(tree, 'node_modules/.vite-bench'),
  resolve: { alias: { 'vtk.js': tree } },
  css: { modules: { localsConvention: 'camelCaseOnly' } },
  define: { __BASE_PATH__: '""', global: 'globalThis' },
  plugins: createVtkPlugins({ includeCjson: true }),
  build: {
    outDir: path.resolve(process.env.BENCH_OUT),
    emptyOutDir: true,
    target: 'esnext',
    chunkSizeWarningLimit: 20000,
    rolldownOptions: { input: path.join(import.meta.dirname, 'page.html') },
  },
};
