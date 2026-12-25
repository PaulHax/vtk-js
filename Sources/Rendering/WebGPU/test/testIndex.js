import { expect, it } from 'vitest';

const moduleUrl = (path) => JSON.stringify(new URL(path, import.meta.url).href);

// The class of the view node for a core mapper after only the index of the
// WebGPU backend was imported, as in the browser bundle. This page has all
// view nodes already, so the import runs in a page of its own.
async function getViewNodeClass(mapperName) {
  const frame = document.createElement('iframe');
  try {
    return await new Promise((resolve, reject) => {
      const fail = (message) => reject(new Error(message));
      Object.assign(frame, { resolve, fail });
      frame.srcdoc = `
        <script>window.onerror = frameElement.fail;</script>
        <script type="module" onerror="frameElement.fail('A module did not load.')">
          import WebGPU from ${moduleUrl('../index.js')};
          import mapper from ${moduleUrl(`../../Core/${mapperName}/index.js`)};
          const factory = WebGPU.vtkRenderWindow.newInstance().getViewNodeFactory();
          const node = factory.createNode(mapper.newInstance());
          frameElement.resolve(node.getClassName());
        </script>`;
      document.body.append(frame);
    });
  } finally {
    frame.remove();
  }
}

it
  .skipIf(!__VTK_TEST_WEBGPU__)
  .each(['PointGaussianMapper', 'PointSpriteMapper'])(
  'registers the view node of the %s',
  async (name) => {
    expect(await getViewNodeClass(name)).toBe(`vtkWebGPU${name}`);
  }
);
