# Finish the vtk.js checks on a machine with a GPU

> **Snapshot of 24 December 2026, 20:34 Pacific.** The cloud session that wrote these notes has handed over and pushes nothing more. The local session owns the work now.

## Are these notes still current?

```sh
git ls-remote https://github.com/PaulHax/vtk-js.git upstream-candidates renderer-features-next renderer-features-38-3
```

| Branch | Commit of this snapshot | Contents |
| --- | --- | --- |
| `upstream-candidates` | 1ff8ac355a | Kitware master 9377642b50 (22 December) plus 139 commits, one per change. The first 15 are the pull requests that are already open upstream. |
| `renderer-features-next` | c98cfb4d7e | `upstream-candidates` plus the WebGPU stack as 15 commits. **Test this one.** |
| `renderer-features-38-3` | 8451d78eec | The old stack with the fixes as new commits on top. Its features are the same as in `renderer-features-next`. |

- **All three commits are the same:** the notes are current.
- **Any commit differs, or the local session has results of its own:** the notes are out of date. Trust the branches, their `git log` and the newer results. The tests, times and pictures below hold only for the commits in this table. The commit ids in `UPSTREAM.md` stay valid, because nobody force-pushes, but later fixes are missing there.

An earlier message named c76dc538c8 for `renderer-features-next`. That commit lacks one fix, so fetch again.

Whoever pushes to one of these branches updates this table and the date in the same go.

## Where the work stands

The review and the fixes are done. They were made on a machine without a GPU, so the checks below are left. Everything is on the fork `PaulHax/vtk-js`, and nothing was sent to `Kitware/vtk-js`.

Waiting for Paul, and not done:

- The nine decisions in `UPSTREAM.md`.
- Closing the 16 fork pull requests that are replaced or experimental: #9, #12, #14, #16 to #22, #24 to #26, #42, #43 and #60.
- New descriptions for the 15 fork pull requests listed in `UPSTREAM.md`. `pr-texts/` has a finished text for #31, #56, #82 and #89. #88 has to say that the texture manager now patches the texture of the same owner's last request, and that the mappers no longer pass `existingTexture`.

`UPSTREAM.md` has the order in which to send the changes, what depends on what, and the open decisions.

## Already checked, with a software renderer in headless Chromium

- `renderer-features-next`: WebGPU 1094 tests passed, 0 failed. WebGL 1257 passed, 2 failed.
- `upstream-candidates`: WebGPU 853 passed, 0 failed. WebGL 1080 passed, 2 failed.
- The two failures are `testScalarBar.js` and `testScalarBarSetGenerateTicks.js`. They fail on Kitware master there too, because of the fonts of that machine.
- Each of the 15 commits of `renderer-features-next` passes the type check, the linter and its own tests.
- The newest commit of the three branches (a captured image of a window with child windows) came after these runs. It was tested with the render window, selector and host canvas tests.
- `tiled-vtkjs` against c76dc538c8 of `renderer-features-next`: the type check passes, and so do 127 browser tests (webgpuScene, packedScene, splatPages, gaussianTiles, pointView, surfaceRelief).
- Pictures and times of all scenes of `bench/` against Kitware master, except volumes with WebGPU. Nothing was slower, beyond noise of 5 to 10 %.

## Not checked

- Any real GPU: frame times and pictures.
- WebGPU volumes. The software renderer crashes on them, so no picture of one was ever seen.
- Firefox and Safari.
- `tiled-vtkjs` with recorded data, and the rest of its browser tests.

## To do, most important first

### 1. Compare with Kitware master on the GPU

```sh
git clone -b review-handoff https://github.com/PaulHax/vtk-js.git vtk-review
git clone https://github.com/PaulHax/vtk-js.git vtk-base && (cd vtk-base && git checkout 9377642b50 && npm ci)
git clone -b renderer-features-next https://github.com/PaulHax/vtk-js.git vtk-new && (cd vtk-new && npm ci)
vtk-review/bench/build.sh vtk-base vtk-new
node vtk-review/bench/serve.mjs     # then open the page in a browser that uses the GPU
```

Worktrees of an existing checkout work as well. Open `http://localhost:8123/?api=webgl` and `http://localhost:8123/?api=webgpu`. The page names the GPU and warns when it is a software renderer. It shows CPU and frame times of both builds for each scene, marks slower ones in red, and compares the pictures. A run takes several minutes; keep the tab in front.

Without a window: `node vtk-review/bench/run.mjs vtk-new "api=webgpu"` prints the same report. With `CDP_URL` it uses a Chrome that is already running. On WSL2, start Chrome on the Windows side as `test/browser/headlessGpu.ts` of `tiled-vtkjs` does.

Useful parameters: `scenes=slab,mpr`, `rounds=2`, `repeats=2`, `size=1200` (canvas for the frame times), `frames=20`, `points=300000`, `pictures=0`. With `rounds=0` it only compares pictures, and with `steps=0` it only times first frames.

**The rule: as fast as master or faster.** Look first at what costs GPU time and could only be timed in software:

- `slab`, `slabLabels`, `slabManyLabels` in both APIs: new sampling loops in the reslice mappers.
- `volume` with WebGPU, all steps.
- `mesh`, `actors`, `translucent` with WebGPU: the vertex shader now clips at the near and far planes.
- `wideLines` and `glyph` with WebGPU.

Pictures that differ from master on purpose: `slab` in both APIs (corrected sampling), and `translucent` with WebGPU (master drew these meshes opaque). With the software renderer every other picture was the same, apart from a few edge pixels of `actors`, `spheres` and `sticks` with WebGPU. `views` is blank in both builds, because its child windows hold the picture.

### 2. WebGPU volumes

`http://localhost:8123/?api=webgpu&scenes=volume`. The picture should be the same as on master. Then look at a few volumes by hand: a volume with slices in one view, two renderers, a streamed volume, a light with a transform matrix, and a volume after `releaseGraphicsResources()`.

### 3. Test suites on this machine

In `vtk-new`: `npm test`, `npm run test:webgpu`, `npm run test:firefox`. Then the same for `upstream-candidates`.

### 4. tiled-vtkjs

Its pin is 5d1bd53f21 (`webgpu-points-staging`). Build `renderer-features-next` with `npm run build:esm`, link `dist/esm` as `node_modules/@kitware/vtk.js`, and run:

```sh
npm run typecheck && npm test
npm run test:browser
npm run bench:replay           # once with the old pin and once with the new build, same recordings
```

What changes for it, all intended:

- Images whose sampler has a mipmap filter now really get mip levels. That takes a third more memory for those images.
- `getPixelsAsync()` no longer returns `colorBufferWidth` and `colorBufferSizeInBytes`.
- A bad `directColorArray` throws out of `render()`.
- After a pick between two frames on a host canvas, the WebGL state is that of vtk.js. MapLibre and Mapbox reset theirs at the start of a frame.

If all is well, update `VTKJS_FORK_COMMIT` and `VTKJS_FORK_BRANCH` in `vtkjs-fork.env`.

### 5. VolView, if there is time

Link a build of `upstream-candidates` and check slices, slabs, cropping, widgets, resizing and volumes.

## When something is slower or wrong

`renderer-features-next` is linear, and every commit builds, so `git bisect` between 9377642b50 and the branch finds the commit. Fix it with a new commit on top.

## Rules

- Work on the fork only. No pull requests, comments or pushes to `Kitware/vtk-js`.
- No force-pushes, and no edits to or closing of fork pull requests without asking.
- No issue or pull request numbers of other people in commits or descriptions on GitHub.
- Every message line has at most 100 characters (commitlint).
