# State of the vtk.js branches for upstream

> **Snapshot of 27 December 2026, 22:35 Pacific.** The review, the fixes, the nine decisions and the checks on real GPUs are done.

## Are these notes still current?

```sh
git ls-remote https://github.com/PaulHax/vtk-js.git upstream-candidates renderer-features-next renderer-features-38-3
```

| Branch | Commit of this snapshot | Contents |
| --- | --- | --- |
| `upstream-candidates` | 93ea412b5b | Kitware master 9377642b50 (22 December) plus 245 commits. The first 15 are copies of pull requests that Paul had open upstream. Nine of them are merged by now, see `UPSTREAM.md`. The last 106 are the fixes of 25 to 27 December. |
| `renderer-features-next` | a6717a59ac | Kitware master plus 349 commits: the same changes, the renderer features for WebGPU and WebGL as 15 commits, and 88 more fixes of 25 to 27 December. **Use this one.** |
| `renderer-features-38-3` | 8451d78eec | The old stack. It does not have the fixes of 25 to 27 December. |

- **All three commits are the same:** the notes are current.
- **Any commit differs:** the notes are out of date. Trust the branches, their `git log` and newer results. The tests, times and pictures below hold only for the commits in this table. The commit ids in `UPSTREAM.md` stay valid, because nobody force-pushes, but later fixes are missing there.

Whoever pushes to one of these branches updates this table and the date in the same go.

A small fourth branch, `view-proxy-default-view`, has the new default view of the view proxies on its own, see decision 1 in `UPSTREAM.md`.

## Where the work stands

Everything is on the fork `PaulHax/vtk-js`. Apart from Paul's own pull requests upstream, nothing of it was sent to `Kitware/vtk-js`. Master there has moved to 941301420f since. Everything below is compared with 9377642b50, the base of both branches.

`UPSTREAM.md` has the order in which to send the changes, what depends on what, where each of the new fixes belongs, and what Paul decided on 26 December. The general rule is: no breaking changes for applications that work with master. The commits that only bring back what applications could rely on are marked "(keeps master)" there.

Waiting for Paul, and not done:

- Closing the 16 fork pull requests that are replaced or experimental: #9, #12, #14, #16 to #22, #24 to #26, #42, #43 and #60.
- New descriptions for the 15 fork pull requests listed in `UPSTREAM.md`. `pr-texts/` has a finished text for #31, #56, #82 and #89. #88 has to say that the texture manager now patches the texture of the same owner's last request, and that the mappers no longer pass `existingTexture`.

## What was checked

Two GPUs under Windows, both with Direct3D: an NVIDIA RTX 3000 Ada and an Intel Arc Pro. `npm test` draws with SwiftShader, and Firefox ran on Linux with llvmpipe. Both are software renderers.

At the commits in the table above. Pictures and times compare a build of `renderer-features-next`, which has all changes of `upstream-candidates`, with master. The last commit of each branch came after the full runs. It changes only the test `testRenderException.js` of the render window interactor, which was run again in Chromium and Firefox.

- **Pictures on real GPUs:** the bench page names both GPUs, no software renderer. All WebGL and WebGPU scenes of `bench/` have the same pictures on both, except the ones listed below and rounding: 1 of 255 in at most 4 % of the pixels, and up to 16 of 255 in at most 13 pixels of `mesh` and `pick` with WebGL. These few pixels change from run to run with either build.
- **WebGPU volumes:** the 19 volume scenes of `set=volumes` on both GPUs, among them volumes with slices, meshes and lights, two renderers, streamed data, clipping, and a view after `releaseGraphicsResources()`. At most 2 of 255 in less than 2 % of the pixels, or a case that master draws wrong.
- **Suites of `renderer-features-next`:** `npm test` 1,519 passed, the WebGPU tests in the full Chromium on the NVIDIA GPU 1,368 passed, `npm run test:firefox` 1,519 passed. Nothing failed.
- **Suites of `upstream-candidates`:** `npm test` 1,273 passed, the WebGPU tests in the full Chromium on the NVIDIA GPU 985 passed, `npm run test:firefox` 1,273 passed. Nothing failed.
- **WebGPU suites on the Intel GPU:** nothing failed on either branch.
- **WebGL suites on a real GPU:** all pass on the NVIDIA GPU. On the Intel GPU everything passes except up to five tests that compare two frames for exact equality. Which of them fail changes from run to run, because the Intel driver smooths edges differently for a short time after it has compiled a shader, with either build. They are `testReleaseGraphicsResources.js` of the convolution, forward and radial distortion passes and of the render window, which fail there with Kitware master as well, and the new `Sources/Rendering/OpenGL/RenderWindow/test/testRenderException.js`. They pass with the software renderer that `npm test` uses.
- **A test that depends on the load:** `testHardwareSelectorSpeed.js`, which the branches do not change, compares two times. On the Intel GPU it is at its limit, also with master. On a busy machine it can fail everywhere, also in `npm test` and `npm run test:firefox`. Run it alone then: `npx vitest run testHardwareSelectorSpeed`.
- **Every commit** of both branches after 24 December passes the type check and the linter.
- **`tiled-vtkjs`** with a build of `renderer-features-next`: type check, linter, format check and all 879 unit tests pass, and 445 of 446 browser tests. The other one, "returns to exact depth sorting when orbit ends" in `test/browser/viewOptions.spec.ts`, fails with the old pin as well.
- **Replay of `tiled-vtkjs`** on the NVIDIA GPU, with the old pin and with this build: 3D tiles, a point cloud, and both together, at least four flights each. Both builds draw at the rate of the display while the camera moves, with a median of 17.6 to 17.7 ms and a 95 % quantile of 19 to 26 ms per frame, and end with the same points and triangles.
- **VolView** (December 2026): the type check and all 611 browser tests pass with a build of `renderer-features-next`, as with its own vtk.js 38.2.18.

## Pictures that differ from master on purpose

In the scenes of `bench/`:

- `slab` in both APIs: corrected sampling up to the faces of the slab. The slab is now as thick as `setSlabThickness()` says. On master it reached almost twice as far, so an application that wants its old picture back sets about twice the thickness minus two samples.
- `translucent` with WebGPU: master draws a mesh with an opacity below one opaque when the alpha mode is the default.

With `set=volumes`:

- WebGPU meshes with an opacity below one next to a volume (`volMesh/translucent`), as in `translucent` above.
- WebGPU lines and polygons that cross the plane of the camera, which master leaves out.
- WebGPU volumes in a window with several renderers, or with more volumes than one draw can sample. Master leaves some of them out or draws them in the wrong shape.
- WebGPU light with a transform matrix, which master ignores, and a WebGPU view after `releaseGraphicsResources()`, which stays blank on master.
- WebGPU sticks after an edit of their length, which master ignores.

In the tests of the fixes:

- **Transparency, WebGPU:** translucent pixels on a transparent canvas, and the smoothed edges of an overlay with 4 samples. Master multiplies them by alpha twice, so they are too dark. Translucent actors with no opaque background below them, when the next renderer has the same viewport: master blends them once more for that renderer. An area that no renderer draws any more shows no earlier frame when the bottom renderer draws a background.
- **Edits that master ignores, WebGPU:** a moved image slice, material settings and a line width that change after the first frame.
- **Clipping, WebGPU:** meshes are clipped at the near and far plane, as with WebGL. Call `renderer.resetCameraClippingRange()` after adding or moving actors.
- **Glyph lines, WebGPU:** they have the width of the property.
- **Opaque colors:** colors with four components are drawn opaque when every alpha is 1, also as floats. The alpha of a glTF color counts only for a material that blends or masks.
- **Images without scalars:** nothing is drawn. Master keeps the last picture.
- **Labels of the cube axes** that are given to `newInstance()` are shown.

Other fixes in `UPSTREAM.md` change pictures too, but only where master draws nothing or throws.

An application that calls `setUpdatedExtents()` has to name every part that changed since the last frame, or set no extents and call `modified()`.

What else the bench page can report:

- Some pictures are blank in both builds, and the page says so: `views`, because its child windows hold the picture, `volStream/empty`, a volume without values, and the blend modes of `volModes` that show nothing of this volume.
- Volumes jitter their samples with random numbers. The page seeds them, so the pictures of both builds can be compared.
- After the Intel driver has compiled a shader, it smooths WebGL lines differently for a short time, with either build. `linesInside` can differ in the first run for this reason. Run the page again.

## Times on the GPU

`bench/times.html` with a build of `renderer-features-next` against Kitware master, in headless Chrome 159 under Windows. Each GPU has 276 times: a CPU time, until `render()` returns, and a frame time, until the GPU is done, for every step of 19 scenes with WebGL and 18 with WebGPU. "Slower" and "faster" mean that the 95 % interval of the ratio is more than 3 % away from 1 and outside the difference between two equal builds of master.

The first frame of `actors` with WebGPU on the Intel GPU is from 100 instead of 20 repeats, because the driver sometimes stalls for half a second or a second, with either build.

| GPU | Slower | Faster | Same |
| --- | --- | --- | --- |
| NVIDIA | 32 | 25 | 219 |
| Intel | 32 | 31 | 213 |

Slower on one of the GPUs, master → new:

| API | Scene, step | Time | NVIDIA, ms | Intel, ms |
| --- | --- | --- | --- | --- |
| WebGPU | `mesh`, color | CPU | 0.063 → 0.081 (1.28) | 0.069 → 0.083 (1.21) |
| WebGPU | `overlay`, thickness | CPU | 0.117 → 0.135 (1.15) | 0.100 → 0.128 (1.28) |
| WebGPU | `cpr`, unchanged frame | CPU | 0.061 → 0.077 (1.26) | 0.053 → 0.064 (1.21) |
| WebGPU | `overlay`, scroll | CPU | 0.075 → 0.090 (1.19) | 0.059 → 0.074 (1.26) |
| WebGPU | `spheres`, radius | CPU | 0.055 → 0.068 (1.25) | 0.051 → 0.062 (1.22) |
| WebGPU | `slab`, unchanged frame | CPU | 0.064 → 0.079 (1.24) | 0.056 → 0.066 (1.18) |
| WebGPU | `sticks`, unchanged frame | CPU | 0.047 → 0.058 (1.22) | 0.037 → 0.046 (1.24) |
| WebGPU | `slab`, move | CPU | 0.143 → 0.175 (1.23) | 0.141 → 0.163 (1.16) |
| WebGPU | `spheres`, unchanged frame | CPU | 0.043 → 0.052 (1.21) | 0.036 → 0.044 (1.22) |
| WebGPU | `overlay`, unchanged frame | CPU | same | 0.052 → 0.064 (1.22) |
| WebGPU | `spheres`, camera move | CPU | same | 0.051 → 0.062 (1.22) |
| WebGPU | `slice`, window | CPU | 0.048 → 0.058 (1.20) | same |
| WebGPU | `reslice`, window | CPU | 0.056 → 0.063 (1.12) | 0.060 → 0.071 (1.19) |
| WebGPU | `reslice`, unchanged frame | CPU | 0.056 → 0.067 (1.18) | 0.057 → 0.066 (1.15) |
| WebGPU | `cpr`, window | CPU | 0.062 → 0.073 (1.17) | 0.056 → 0.063 (1.12) |
| WebGL | `reslice`, move | frame | 0.225 → 0.263 (1.17) | same |
| WebGPU | `slice`, unchanged frame | CPU | 0.048 → 0.055 (1.16) | same |
| WebGPU | `sticks`, camera move | CPU | 0.053 → 0.061 (1.16) | 0.057 → 0.066 (1.15) |
| WebGPU | `slabLabels`, unchanged frame | CPU | 0.064 → 0.072 (1.14) | 0.068 → 0.079 (1.16) |
| WebGPU | `slabManyLabels`, unchanged frame | CPU | same | 0.068 → 0.078 (1.15) |
| WebGPU | `mesh`, points | CPU | 0.302 → 0.346 (1.15) | 0.301 → 0.324 (1.08) |
| WebGPU | `slice`, scroll | CPU | 0.050 → 0.057 (1.13) | same |
| WebGL | `mpr`, unchanged frame | CPU | 0.113 → 0.128 (1.13) | 0.100 → 0.111 (1.11) |
| WebGL | `reslice`, stream | CPU | 0.356 → 0.402 (1.13) | 0.340 → 0.375 (1.10) |
| WebGL | `slab`, move | CPU | 0.045 → 0.048 (1.08) | 0.046 → 0.052 (1.12) |
| WebGPU | `cpr`, width | CPU | same | 0.128 → 0.143 (1.11) |
| WebGL | `volume`, opacity | CPU | 0.127 → 0.141 (1.11) | same |
| WebGPU | `actors`, first frame | frame | 111 → 123 (1.11) | 95.9 → 105 (1.10) |
| WebGL | `mpr`, camera move | CPU | same | 0.111 → 0.123 (1.11) |
| WebGL | `reslice`, move | CPU | same | 0.170 → 0.189 (1.11) |
| WebGL | `slab`, unchanged frame | CPU | 0.019 → 0.020 (1.07) | 0.017 → 0.019 (1.09) |
| WebGL | `cpr`, width | CPU | same | 0.037 → 0.040 (1.09) |
| WebGL | `volume`, stream | CPU | 0.112 → 0.122 (1.08) | same |
| WebGL | `cpr`, window | CPU | 0.021 → 0.022 (1.08) | 0.019 → 0.021 (1.06) |
| WebGPU | `reslice`, stream | CPU | 0.522 → 0.566 (1.08) | 0.545 → 0.578 (1.06) |
| WebGL | `slice`, scroll | CPU | 0.137 → 0.147 (1.08) | same |
| WebGPU | `reslice`, move | CPU | same | 0.302 → 0.325 (1.08) |
| WebGL | `slice`, unchanged frame | CPU | 0.013 → 0.014 (1.08) | same |
| WebGPU | `mesh`, scalars | CPU | same | 0.438 → 0.468 (1.07) |
| WebGL | `wideLines`, unchanged frame | frame | 0.257 → 0.274 (1.07) | same |
| WebGL | `cpr`, unchanged frame | CPU | 0.016 → 0.017 (1.06) | 0.015 → 0.016 (1.05) |

- **First frame of `actors` with WebGPU:** the first frame of 200 meshes takes about 10 % longer, once per view. Later frames of the same scene take a little more than half as long as on master.
- **CPU times:** the new build takes 1 to 46 microseconds more in these steps. In a small WebGPU scene that is about 10 microseconds per frame. Changing the scalars of `reslice` costs the most, because the filters now check whether an input was replaced.
- **Frame times with WebGL:** `reslice`, move, and `wideLines`, unchanged frame, are 0.02 to 0.04 ms slower on the NVIDIA GPU and equal on the Intel GPU.
- **Splats:** compared with c98cfb4d7e, no splat scene is slower, on both GPUs and with both APIs. Master has no splats.

Faster by a fifth or more on one of the GPUs:

| API | Scene, step | Time | NVIDIA, ms | Intel, ms |
| --- | --- | --- | --- | --- |
| WebGL | `slabLabels`, first frame | CPU | 695 → 43.0 (0.06) | 641 → 13.4 (0.02) |
| WebGL | `slabManyLabels`, first frame | CPU | 695 → 44.3 (0.06) | 636 → 14.1 (0.02) |
| WebGL | `slabLabels`, first frame | frame | 719 → 50.8 (0.07) | 1004 → 22.8 (0.02) |
| WebGL | `slabManyLabels`, first frame | frame | 716 → 51.9 (0.07) | 978 → 24.2 (0.02) |
| WebGL | `mpr`, first frame | CPU | 129 → 26.7 (0.21) | 108 → 18.4 (0.17) |
| WebGL | `mpr`, first frame | frame | 139 → 34.4 (0.25) | 118 → 26.6 (0.23) |
| WebGL | `slabLabels`, unchanged frame | frame | 0.670 → 0.249 (0.37) | 4.00 → 1.03 (0.26) |
| WebGL | `slab`, first frame | CPU | 46.6 → 22.4 (0.48) | 39.0 → 12.7 (0.33) |
| WebGL | `slabManyLabels`, unchanged frame | frame | 1.06 → 0.414 (0.39) | 5.44 → 2.05 (0.38) |
| WebGL | `slab`, first frame | frame | 54.6 → 30.1 (0.55) | 51.5 → 20.5 (0.40) |
| WebGPU | `actors`, one | CPU | 9.27 → 4.67 (0.50) | 9.29 → 4.43 (0.48) |
| WebGPU | `actors`, camera move | CPU | 10.6 → 5.27 (0.50) | 9.86 → 5.39 (0.55) |
| WebGPU | `pick`, pick | frame | 49.5 → 29.1 (0.59) | 30.9 → 15.4 (0.50) |
| WebGPU | `actors`, unchanged frame | CPU | 9.22 → 4.81 (0.52) | 9.61 → 4.82 (0.50) |
| WebGPU | `actors`, one | frame | 11.2 → 5.86 (0.52) | 11.2 → 6.38 (0.57) |
| WebGPU | `actors`, unchanged frame | frame | 10.8 → 5.70 (0.53) | 13.0 → 7.06 (0.54) |
| WebGPU | `translucent`, camera move | CPU | 0.657 → 0.380 (0.58) | 0.544 → 0.290 (0.53) |
| WebGPU | `translucent`, unchanged frame | CPU | 0.672 → 0.368 (0.55) | 0.508 → 0.277 (0.55) |
| WebGPU | `actors`, camera move | frame | 11.7 → 6.96 (0.59) | 14.4 → 8.48 (0.59) |
| WebGPU | `translucent`, unchanged frame | frame | 0.740 → 0.451 (0.61) | same |
| WebGPU | `translucent`, camera move | frame | 0.793 → 0.523 (0.66) | same |
| WebGL | `slab`, unchanged frame | frame | same | 1.64 → 1.15 (0.70) |
| WebGL | `slab`, move | frame | same | 1.75 → 1.23 (0.70) |
| WebGL | `reslice`, first frame | CPU | 19.7 → 15.1 (0.77) | 17.1 → 12.1 (0.71) |
| WebGL | `reslice`, first frame | frame | 23.7 → 19.9 (0.84) | 23.1 → 16.6 (0.72) |
| WebGPU | `glyph`, unchanged frame | CPU | 0.081 → 0.061 (0.76) | 0.070 → 0.056 (0.79) |

## How to repeat the checks

### Compare with Kitware master

```sh
git clone -b review-handoff https://github.com/PaulHax/vtk-js.git vtk-review
git clone https://github.com/PaulHax/vtk-js.git vtk-base && (cd vtk-base && git checkout 9377642b50 && npm ci)
git clone -b renderer-features-next https://github.com/PaulHax/vtk-js.git vtk-new && (cd vtk-new && npm ci)
vtk-review/bench/build.sh vtk-base vtk-new
node vtk-review/bench/serve.mjs     # then open the page in a browser that uses the GPU
```

Worktrees of an existing checkout work as well. Open `http://localhost:8123/?api=webgl` and `http://localhost:8123/?api=webgpu`. The page names the GPU and warns when it is a software renderer. It shows CPU and frame times of both builds for each scene, marks slower ones in red, and compares the pictures. A run takes several minutes; keep the tab in front.

Without a window, while `serve.mjs` runs in another terminal: `node vtk-review/bench/run.mjs vtk-new "api=webgpu"` prints the same report. It starts the Chromium of Playwright, so run `npx playwright install chromium` in `vtk-new` once before. On Windows set `CHROME` to the path of `chrome.exe` instead, because the headless shell of Playwright has no WebGPU adapter there. With `CDP_URL` it uses a Chrome that is already running. On WSL2, start Chrome on the Windows side as `test/browser/headlessGpu.ts` of `tiled-vtkjs` does.

Useful parameters: `scenes=slab,mpr`, `rounds=2`, `repeats=2`, `size=1200` (canvas for the frame times), `frames=20`, `points=300000`, `pictures=0`. With `rounds=0` it only compares pictures, and with `steps=0` it only times first frames.

`set=volumes` compares the pictures of 23 more scenes, 19 of them with volumes: `http://localhost:8123/?api=webgpu&set=volumes`. This takes up to 15 minutes with WebGPU the first time, because Direct3D compiles large volume shaders slowly.

For times, `http://localhost:8123/times.html?api=webgpu` is better. It loads both builds into one page and lets them take turns in random order. Master takes part twice, and the last column shows how much two equal builds differ. A row is red only when the 95 % interval of its ratio is more than 3 % above 1 and outside of that difference. All scenes take about six to fifteen minutes. `scenes=slab,mpr` and `steps=first,still` pick some, `firsts=60` measures first frames longer, `rounds=300&seconds=10` the CPU times, and `slowRounds=60&seconds=10` the frame times. A step ends after `seconds`, 1.8 by default. `run.mjs` runs this page too: `node vtk-review/bench/run.mjs vtk-new "times.html?api=webgpu"`.

Three more things help to trust a time:

- `index.html` runs one build after the other. On a laptop GPU, the second of two equal builds can look 5 to 15 % slower there. To see it, build master for both sides with `vtk-review/bench/build.sh vtk-base vtk-base`, and build again with `vtk-new` afterwards.
- Direct3D drivers reuse the shaders of an equal build. `times.html` therefore lets both builds take part equally often in first frames.
- Look at the frame time and not only at the CPU time. Direct3D compiles shaders in the first frames.

The splat scenes run only when both builds have splats. To compare them, use c98cfb4d7e as the base.

### Test suites

`npx playwright install chromium firefox` once, then `npm test`, `npm run test:webgpu` and `npm run test:firefox` on both branches. On Linux without a GPU, run `CI=1 npm run test:webgpu`. Firefox opens a window. On Linux without a display, run `xvfb-run -a npm run test:firefox`.

On Windows, the headless shell of Playwright has no WebGPU adapter. This configuration runs the tests in the full Chromium on a real GPU:

```sh
cd vtk-new
TREE=. WEBGPU=1 NO_WEBGL=1 npx vitest run --config ../vtk-review/bench/gpu.vitest.config.mjs
```

Without `WEBGPU` and `NO_WEBGL` it runs the WebGL tests, and `GPU=intel` takes the integrated GPU. SwiftShader loses the device on the volume shader, so most of the WebGPU volume tests skip themselves there.

### tiled-vtkjs

Its pin is 5d1bd53f21 (`webgpu-points-staging`). Build `renderer-features-next` with `npm run build:esm`, link `dist/esm` as `node_modules/@kitware/vtk.js`, and run:

```sh
npm run typecheck && npm test
npm run test:browser
```

To time a streamed scene, replay one gesture with the old pin and with the new build. The recordings in `test/recordings` are too old for the current viewer. Capture a new one first, as the README of that folder describes, and then run in a Unix shell:

```sh
export TILED_VTKJS_REPLAY_RECORDINGS=my-recording.json
TILED_VTKJS_REPLAY_NETWORK=record npm run bench:replay        # once with each build, to store the tiles
TILED_VTKJS_REPLAY_OUT=artifacts/old npm run bench:replay     # with the old pin
TILED_VTKJS_REPLAY_OUT=artifacts/new npm run bench:replay     # with the new build
```

The report shows no times for the moving camera. `scripts/traceMetrics.ts` looks for them in `governor.regime`, but the viewer now writes `state.coordinator.motion.moving`. Take the frames with that flag from the JSON files. A replay fails when it needs a range of a point cloud that no recording run has asked for. With `TILED_VTKJS_REPLAY_NETWORK=record` it takes the rest from the cache and loads only that range.

What changes for it, all intended:

- Images whose sampler has a mipmap filter now really get mip levels. That takes a third more memory for those images.
- `getPixelsAsync()` reads the color texture of the opaque pass, as on Kitware master. It draws nothing, and the colors of translucent pixels are multiplied by alpha. Before, it gave the presented image with straight alpha. It still gives that image for a reduced image and for renderers that are joined on the canvas.
- `captureNextImage()` resolves to an empty string when its view is deleted first. Before, it never settled.
- A bad `directColorArray` or `pointOrder` logs one error and draws nothing, with WebGL and WebGPU. Before, a bad `directColorArray` threw out of `render()` with WebGL.
- `vtkWebGPUFrameTimer` is unchanged on this branch, but it does not go upstream. `view.getRenderTimer()` gives the times of each pass, as in C++ VTK.
- After a pick between two frames on a host canvas, the WebGL state is that of vtk.js. MapLibre and Mapbox reset theirs at the start of a frame.
- The scene of the host now also hides translucent actors and volumes that are behind it. In Firefox this needs a host canvas with a stencil buffer, as MapLibre and Mapbox create it.

## When something is slower or wrong

`renderer-features-next` is linear, and every commit builds, so `git bisect` between 9377642b50 and the branch finds the commit. Fix it with a new commit on top.

## Rules

- Work on the fork only. No pull requests, comments or pushes to `Kitware/vtk-js`.
- No force-pushes, and no edits to or closing of fork pull requests without asking.
- No issue or pull request numbers of other people in commits or descriptions on GitHub.
- Every message line has at most 100 characters (commitlint).
