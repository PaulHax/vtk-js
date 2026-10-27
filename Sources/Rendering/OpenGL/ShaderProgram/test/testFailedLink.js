import { describe, expect, it, vi } from 'vitest';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';

import vtkShaderProgram from 'vtk.js/Sources/Rendering/OpenGL/ShaderProgram';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import {
  createConeActor,
  createTrackedRenderView,
} from 'vtk.js/Sources/Testing/renderTestUtils';

function createContext() {
  let nextHandle = 1;
  return {
    VERTEX_SHADER: 'VERTEX_SHADER',
    FRAGMENT_SHADER: 'FRAGMENT_SHADER',
    createShader: () => nextHandle++,
    shaderSource() {},
    compileShader() {},
    getShaderParameter: () => true,
    deleteShader() {},
    createProgram: () => nextHandle++,
    attachShader() {},
    detachShader: vi.fn(),
    linkProgram() {},
    getProgramParameter: vi.fn(() => true),
    getProgramInfoLog: () => 'link failed',
    deleteProgram: vi.fn(),
  };
}

it('deletes the program when its link fails so a retry starts clean', () => {
  const gl = createContext();
  const program = vtkShaderProgram.newInstance();
  program.setContext(gl);
  program.getVertexShader().setSource('void main() {}');
  program.getFragmentShader().setSource('void main() {}');

  allowLogs('error', /Error linking shader/);
  allowLogs('error', /Links failed/);
  gl.getProgramParameter.mockReturnValueOnce(false);
  expect(program.compileShader()).toBe(0);
  const failedHandle = gl.deleteProgram.mock.calls[0]?.[0];
  expect(failedHandle).toBeTruthy();
  expect(program.getHandle()).toBe(0);

  // the retry creates a new program; detaching the old shaders from it is
  // INVALID_OPERATION, so the stale attachment handles must be cleared
  expect(program.compileShader()).toBe(1);
  expect(program.getHandle()).not.toBe(failedHandle);
  expect(gl.detachShader).not.toHaveBeenCalled();
});

// Tracks the programs and shaders created on gl. The returned function stops
// tracking and counts those GL still holds, which includes a deleted shader
// that a program keeps attached.
function trackLiveObjects(gl) {
  const createProgram = vi.spyOn(gl, 'createProgram');
  const createShader = vi.spyOn(gl, 'createShader');
  return () => {
    const created = (create) => create.mock.results.map(({ value }) => value);
    const counts = {
      programs: created(createProgram).filter((p) => gl.isProgram(p)).length,
      shaders: created(createShader).filter((s) => gl.isShader(s)).length,
    };
    createProgram.mockRestore();
    createShader.mockRestore();
    return counts;
  };
}

describe.skipIf(__VTK_TEST_NO_WEBGL__)('failed shader link', () => {
  // The next render retries the build, so the failed link must leave nothing
  // behind for it.
  it('leaves no GL objects behind once the retry succeeds', async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    renderer.addActor(createConeActor(gc));
    renderer.resetCamera();
    const gl = view.getContext();

    const stopTrackingRetry = trackLiveObjects(gl);
    vi.spyOn(gl, 'getProgramParameter').mockReturnValueOnce(false);
    allowLogs('error', /^(Error linking shader|Links failed)/, 2);
    const failed = view.captureNextImage();
    renderWindow.render();
    const recovered = view.captureNextImage();
    renderWindow.render();
    const afterRetry = stopTrackingRetry();
    const glError = gl.getError();

    view.releaseGraphicsResources();
    const stopTrackingBuild = trackLiveObjects(gl);
    const reference = view.captureNextImage();
    renderWindow.render();
    const afterSingleBuild = stopTrackingBuild();

    expect(afterRetry).toEqual(afterSingleBuild);
    expect(glError).toBe(gl.NO_ERROR);
    expect(await failed).not.toBe(await reference);
    expect(await recovered).toBe(await reference);
    gc.releaseResources();
  });
});
