# Finish the vtk.js checks on a machine with a GPU

The review and the fixes were done on a machine without a GPU. Everything below is on the fork `PaulHax/vtk-js`. Nothing was sent to `Kitware/vtk-js`.

| Branch | Commit | Contents |
| --- | --- | --- |
| `upstream-candidates` | 57f0296ed7 | Kitware master 9377642b50 (22 December) plus 138 commits, one per change. The first 15 are the pull requests that are already open upstream. |
| `renderer-features-next` | c76dc538c8 | `upstream-candidates` plus the WebGPU stack as 15 commits. **Test this one.** |
| `renderer-features-38-3` | 71b758c240 | The old stack with the fixes as new commits on top. Its features are the same as in `renderer-features-next`. |

`UPSTREAM.md` has the order in which to send the changes, what depends on what, and the open decisions.

## Already checked, with a software renderer in headless Chromium

- `renderer-features-next`: WebGPU 1094 tests passed, 0 failed. WebGL 1257 passed, 2 failed.
- `upstream-candidates`: WebGPU 853 passed, 0 failed. WebGL 1080 passed, 2 failed.
- The two failures are `testScalarBar.js` and `testScalarBarSetGenerateTicks.js`. They fail on Kitware master there too, because of the fonts of that machine.
- Each of the 15 commits of `renderer-features-next` passes the type check, the linter and its own tests.

## Not checked

- Any real GPU: frame times and pictures.
- WebGPU volumes. The software renderer crashes on them, so no picture of one was ever seen.
- Firefox and Safari.
- `tiled-vtkjs` with recorded data. Its browser tests passed against cf25a1de2f, an earlier commit of `renderer-features-38-3`, not against `renderer-features-next`.

## To do, most important first

### 1. Compare with Kitware master on the GPU

```sh
git clone https://github.com/PaulHax/vtk-js.git vtk-base && (cd vtk-base && git checkout 9377642b50 && npm ci)
git clone https://github.com/PaulHax/vtk-js.git vtk-new  && (cd vtk-new && git checkout renderer-features-next && npm ci)
cd bench                       # this directory of the review-handoff branch
./build.sh ../vtk-base ../vtk-new
node serve.mjs                 # then open the page in a browser that uses the GPU
```

Worktrees of an existing checkout work as well. Open `http://localhost:8123/?api=webgl` and `http://localhost:8123/?api=webgpu`. The page names the GPU and warns when it is a software renderer. It shows CPU and frame times of both builds for each scene, marks slower ones in red, and compares the pictures. A run takes several minutes; keep the tab in front.

Without a window: `node run.mjs ../vtk-new "api=webgpu"` prints the same report. With `CDP_URL` it uses a Chrome that is already running. On WSL2, start Chrome on the Windows side as `test/browser/headlessGpu.ts` of `tiled-vtkjs` does.

Useful parameters: `scenes=slab,mpr`, `rounds=2`, `repeats=2`, `size=1200` (canvas for the frame times), `frames=20`, `points=300000`, `pictures=0`. With `rounds=0` it only compares pictures.

**The rule: as fast as master or faster.** Look first at what costs GPU time and could only be timed in software:

- `slab`, `slabLabels`, `slabManyLabels` in both APIs: new sampling loops in the reslice mappers.
- `volume` with WebGPU, all steps.
- `mesh`, `actors`, `translucent` with WebGPU: the vertex shader now clips at the near and far planes.
- `wideLines` and `glyph` with WebGPU.

Pictures that differ from master on purpose: `slab`, `slabLabels` and `slabManyLabels` in both APIs (corrected sampling), `translucent` with WebGPU (master drew these meshes opaque), and `edited` pictures of `spheres` with WebGPU (master ignored the new radius). Every other picture should be the same.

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

`renderer-features-next` is linear, and each of its last 15 commits builds, so `git bisect` between 9377642b50 and the branch finds the commit. Fix it with a new commit on top.

## Rules

- Work on the fork only. No pull requests, comments or pushes to `Kitware/vtk-js`.
- No force-pushes, and no edits to or closing of fork pull requests without asking.
- No issue or pull request numbers of other people in commits or descriptions on GitHub.
- Every message line has at most 100 characters (commitlint).
