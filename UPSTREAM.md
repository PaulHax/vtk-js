# What to send upstream, and in which order

Commits are on `upstream-candidates` unless a table says otherwise. The pull requests that are already open upstream go first; they are the first 15 commits of that branch. "Needs" was tested by picking each row onto Kitware master alone and with what it needs. Rows without an entry apply alone.

"Test helper" means that the tests use `countDifferingPixels()`. The first of those pull requests has to bring the change of `Sources/Testing/testUtils.js` from 63948ace3a, which applies to master alone.

## WebGL and core

| # | Pull request | What was wrong | Commits | Fork PR | Needs |
| --- | --- | --- | --- | --- | --- |
| 1 | Draw again after a failed shader build | A prop whose shader failed once never came back, and every later render threw. | [a912ea0c3f … f939d20def](https://github.com/PaulHax/vtk-js/compare/e63380733a...f939d20def) (5) | [#52](https://github.com/PaulHax/vtk-js/pull/52), [#53](https://github.com/PaulHax/vtk-js/pull/53) |  |
| 2 | Render again after a render throws | The view stayed frozen, or drew into a framebuffer that nobody sees. | [e321320e4d … de083dd325](https://github.com/PaulHax/vtk-js/compare/f939d20def...de083dd325) (4) | [#59](https://github.com/PaulHax/vtk-js/pull/59) | 1 |
| 3 | Draw again after a lost WebGL context | Every prop stayed black or missing once the context was back. | [8fc1cc9822](https://github.com/PaulHax/vtk-js/commit/8fc1cc9822), [57f0296ed7](https://github.com/PaulHax/vtk-js/commit/57f0296ed7) |  | 2, test helper |
| 4 | Curved planar slices: rebuild released textures | A slice threw after another prop replaced their shared lookup table. | [52234b9237](https://github.com/PaulHax/vtk-js/commit/52234b9237) | [#56](https://github.com/PaulHax/vtk-js/pull/56) |  |
| 5 | Reslice mapper: cropped images and slabs | Cropped images were drawn at an offset, and slabs missed their last samples. | [ce1c4f0714 … 8a6fa600b7](https://github.com/PaulHax/vtk-js/compare/52234b9237...8a6fa600b7) (2) | [#64](https://github.com/PaulHax/vtk-js/pull/64) |  |
| 6 | Reslice mapper: release and share its GPU objects | Shader programs piled up with every new mapper, slab change and scroll step. | [86ab145024 … 16543af135](https://github.com/PaulHax/vtk-js/compare/8a6fa600b7...16543af135) (3) | [#45](https://github.com/PaulHax/vtk-js/pull/45) | 2, 5 |
| 7 | Images without scalars, inputs older than the last frame | Such images threw or kept the old slice, and an older input was not drawn. | [db443e5262](https://github.com/PaulHax/vtk-js/commit/db443e5262), [f9b125c955](https://github.com/PaulHax/vtk-js/commit/f9b125c955) | [#51](https://github.com/PaulHax/vtk-js/pull/51) | 6, your open ones, test helper |
| 8 | Widgets: end the animations of deleted views | A removed widget or a deleted view left the others rendering for good. | [6019ef9a78 … f746a01e92](https://github.com/PaulHax/vtk-js/compare/db443e5262...f746a01e92) (4) | [#44](https://github.com/PaulHax/vtk-js/pull/44) |  |
| 9 | Resized views | The view flashed empty on each resize and rendered twice. | [a5d6eebd99 … faf5187e9d](https://github.com/PaulHax/vtk-js/compare/d997fa6dff...faf5187e9d) (4) | [#74](https://github.com/PaulHax/vtk-js/pull/74), [#73](https://github.com/PaulHax/vtk-js/pull/73) |  |
| 10 | View proxy camera | Observers saw poses that never existed. See decision 1. | [435121682a … d997fa6dff](https://github.com/PaulHax/vtk-js/compare/f27e3c98c4...d997fa6dff) (3) | [#63](https://github.com/PaulHax/vtk-js/pull/63) |  |
| 11 | Release the slots of `onModified` callbacks | A long-lived object kept a slot per former subscriber, and `modified()` walked them all. | [9afa994d23](https://github.com/PaulHax/vtk-js/commit/9afa994d23) |  |  |
| 12 | `getState()` with reference cycles | `JSON.stringify()` of a rendered view overflowed the stack. | [b9de051c70 … e7e4566ff3](https://github.com/PaulHax/vtk-js/compare/9afa994d23...e7e4566ff3) (2) | [#31](https://github.com/PaulHax/vtk-js/pull/31) |  |
| 13 | Run a filter again when its input was replaced | The output stayed stale when the new input was older data. | [cf1ed9ec15](https://github.com/PaulHax/vtk-js/commit/cf1ed9ec15) |  |  |
| 14 | Point and cell caches, deep copies | Cell counts were wrong after an edit in place, and deep copies shared storage. | [786db39bed](https://github.com/PaulHax/vtk-js/commit/786db39bed) |  |  |
| 15 | No warnings from valid filter runs | Some filters logged a `vtkDataArray` warning on every valid run. | [e0dd5e0cc1 … f27e3c98c4](https://github.com/PaulHax/vtk-js/compare/e7e4566ff3...f27e3c98c4) (5) | [#62](https://github.com/PaulHax/vtk-js/pull/62) |  |
| 16 | Seven small fixes, one pull request each | See the list below the table. | [9e8e738ba9](https://github.com/PaulHax/vtk-js/commit/9e8e738ba9), [20de1e6056](https://github.com/PaulHax/vtk-js/commit/20de1e6056), [280b5a6b42](https://github.com/PaulHax/vtk-js/commit/280b5a6b42), [7348d0aa4d](https://github.com/PaulHax/vtk-js/commit/7348d0aa4d), [e2435336e8](https://github.com/PaulHax/vtk-js/commit/e2435336e8), [68bc2ecdc5](https://github.com/PaulHax/vtk-js/commit/68bc2ecdc5), [128904c67c](https://github.com/PaulHax/vtk-js/commit/128904c67c) |  | some 2, test helper |
| 17 | Small defects, best split by folder | Wrong names, missing getters and typos that the type declarations brought to light. | [5e9e986642 … bd6d0b7f98](https://github.com/PaulHax/vtk-js/compare/faf5187e9d...bd6d0b7f98) (31) | [#34](https://github.com/PaulHax/vtk-js/pull/34) |  |

Row 16, one pull request each:

- 9e8e738ba9: the color buffer of a mesh that loses its colors is freed.
- 20de1e6056: a texture that appears after the first frame is drawn.
- 280b5a6b42: `setRepeat(false)` has an effect. Needs the test helper.
- 7348d0aa4d with 1ff8ac355a: `captureNextImage()` after a pick gives the next frame, not a blank picture. Squash the two, because the first alone breaks captures of windows with child windows. Needs row 2 and the test helper.
- e2435336e8: the convolution and radial distortion passes draw every frame, not only the first. Needs row 2.
- 68bc2ecdc5: `setProperty()` of a prop marks it as modified.
- 128904c67c: a mesh gets its colors again when its scalars come back.

## WebGPU

| # | Pull request | What was wrong | Commits | Fork PR | Needs |
| --- | --- | --- | --- | --- | --- |
| 18 | Initialize the render window once, report failure | Renders and picks waited forever when WebGPU could not start. | [e9ac8db2e2 … 6ddf6b3f09](https://github.com/PaulHax/vtk-js/compare/0d88522399...6ddf6b3f09) (5) | [#87](https://github.com/PaulHax/vtk-js/pull/87) |  |
| 19 | Render again after a release or a lost device | The view stayed empty, picks found nothing, spheres and sticks ignored edits. | [a5362e8f34 … 95f5ead5c7](https://github.com/PaulHax/vtk-js/compare/6ddf6b3f09...95f5ead5c7) (7) | [#86](https://github.com/PaulHax/vtk-js/pull/86) | 18 |
| 20 | Image slices | Slices vanished after a release, 16-bit label maps had no outline, moved images stayed in place. | [42d447d7d2 … da2679efaf](https://github.com/PaulHax/vtk-js/compare/95f5ead5c7...da2679efaf) (8) | [#85](https://github.com/PaulHax/vtk-js/pull/85) | 1, 2, 5, 6 |
| 21 | Reslice mapper as on WebGL | Cropped images at an offset, black inputs without a color function, wrong slabs. | [f3d571ea0c](https://github.com/PaulHax/vtk-js/commit/f3d571ea0c), [4025dbcd8c … 76cefa8505](https://github.com/PaulHax/vtk-js/compare/68bc2ecdc5...76cefa8505) (3) |  | 20 |
| 22 | Lights | The transform matrix was ignored, and a light that was switched off still counted. | [1e0dd75517 … fa7d34b284](https://github.com/PaulHax/vtk-js/compare/da2679efaf...fa7d34b284) (5) | [#89](https://github.com/PaulHax/vtk-js/pull/89) |  |
| 23 | Streamed image blocks | A block could land in the texture of another array of the same size. | [1bd22e944c](https://github.com/PaulHax/vtk-js/commit/1bd22e944c) | [#88](https://github.com/PaulHax/vtk-js/pull/88) |  |
| 24 | Normalized 16-bit textures | They were bound as filterable, which WebGPU does not allow. | [624546f931](https://github.com/PaulHax/vtk-js/commit/624546f931) | [#67](https://github.com/PaulHax/vtk-js/pull/67) |  |
| 25 | Glyph lines and clipping | Glyph lines were one pixel wide, and meshes ignored the clipping range. | [f3c23bd1d5 … 517bd5c2a4](https://github.com/PaulHax/vtk-js/compare/e8d1bedb82...517bd5c2a4) (2) |  |  |
| 26 | No normals for meshes without lighting | Saves memory and a third of the CPU time of the first frame. | [a3906f14d9](https://github.com/PaulHax/vtk-js/commit/a3906f14d9) |  |  |
| 27 | Keep the vertex buffers when the camera moves | Close to a mesh, every camera move uploaded all of its points again. | [3dbd4aa8b5](https://github.com/PaulHax/vtk-js/commit/3dbd4aa8b5), [ab12cc8c32](https://github.com/PaulHax/vtk-js/commit/ab12cc8c32) |  |  |
| 28 | Mesh opacity | A mesh with an opacity below one was drawn opaque by default. | [069d83b13b](https://github.com/PaulHax/vtk-js/commit/069d83b13b) |  |  |
| 29 | Shading models | Meshes with different shading in one view all got the shading of the first. | [caba5b97f5](https://github.com/PaulHax/vtk-js/commit/caba5b97f5) |  | test helper |
| 30 | Edges after a pick | A point pick left the edges of a surface covered. | [cef049d0ab](https://github.com/PaulHax/vtk-js/commit/cef049d0ab) |  | 27, test helper |
| 31 | `vtkTexture.setFlipY()` | New: textures whose first row is on top, such as those of glTF. See decision 3. | [e8d1bedb82](https://github.com/PaulHax/vtk-js/commit/e8d1bedb82) |  |  |
| 32 | `vtkRenderTimerLog` | New: GPU time per render pass. See decision 2. | [71830f2c36](https://github.com/PaulHax/vtk-js/commit/71830f2c36) | [#82](https://github.com/PaulHax/vtk-js/pull/82) | 18, 12 |
| 33 | Camera test | Test only: off-center parallel projections. | [0d88522399](https://github.com/PaulHax/vtk-js/commit/0d88522399) |  |  |
| 34 | Fail tests on unexpected logs | Last, because every other branch has to log nothing unexpected first. | [3c3df12a13 … fa35e2ec59](https://github.com/PaulHax/vtk-js/compare/a3906f14d9...fa35e2ec59) (3) | [#61](https://github.com/PaulHax/vtk-js/pull/61) | all others |

## Renderer features, on `renderer-features-next`

| # | Commit | Subject |
| --- | --- | --- |
| 1 | [a4af79fd0c](https://github.com/PaulHax/vtk-js/commit/a4af79fd0c) | feat(Texture): support compressed mip chains and explicit sampling |
| 2 | [65898b5929](https://github.com/PaulHax/vtk-js/commit/65898b5929) | feat(OpenGL): prepare hidden geometry and retain buffers across visibility changes |
| 3 | [2c557f7de0](https://github.com/PaulHax/vtk-js/commit/2c557f7de0) | feat(OpenGL): render into a host canvas and restore its graphics state |
| 4 | [4245b8a565](https://github.com/PaulHax/vtk-js/commit/4245b8a565) | feat(WebGPU): request supported adapter limits and optional timestamps |
| 5 | [75b872cd18](https://github.com/PaulHax/vtk-js/commit/75b872cd18) | feat(WebGPU): support asynchronous pipelines and render pass timing |
| 6 | [9908fdccbf](https://github.com/PaulHax/vtk-js/commit/9908fdccbf) | feat(WebGPU): add scaled pass attachments and source-over compositing |
| 7 | [4ab7366a04](https://github.com/PaulHax/vtk-js/commit/4ab7366a04) | perf(WebGPU): reuse mesh draw state and track material and data edits |
| 8 | [b2d558a0b7](https://github.com/PaulHax/vtk-js/commit/b2d558a0b7) | feat(WebGPU): store point and Gaussian attributes in reusable GPU pages |
| 9 | [d01773b90e](https://github.com/PaulHax/vtk-js/commit/d01773b90e) | feat(WebGPU): sort Gaussian depth keys with a bounded GPU workspace |
| 10 | [efcd67657c](https://github.com/PaulHax/vtk-js/commit/efcd67657c) | feat(Rendering): add point sprite and Gaussian mapper data models |
| 11 | [cf278ab609](https://github.com/PaulHax/vtk-js/commit/cf278ab609) | feat(OpenGL): draw point sprites and Gaussian splats |
| 12 | [c7015e9603](https://github.com/PaulHax/vtk-js/commit/c7015e9603) | feat(WebGPU): project and render Gaussian splats in depth order |
| 13 | [bc734fe324](https://github.com/PaulHax/vtk-js/commit/bc734fe324) | feat(WebGPU): draw paged point sprites with coverage and opacity |
| 14 | [080515236b](https://github.com/PaulHax/vtk-js/commit/080515236b) | feat(WebGPU): add eye-dome lighting for point clouds |
| 15 | [c76dc538c8](https://github.com/PaulHax/vtk-js/commit/c76dc538c8) | docs(WebGPU): describe rendering and resource lifetimes |

Send them in this order. Commits 8 and 9 come before the point mappers because the typings of the mappers name them. The branch ends with a copy of 1ff8ac355a (row 16).

## Speed so far

`renderer-features-next` at c98cfb4d7e against Kitware master, with the scenes of `bench/` at 300 x 300 pixels. CPU times and a software renderer only.

| Case | Master | New |
| --- | --- | --- |
| WebGL, three reslice planes with label outlines, first frame | 157 ms, 18 shader compiles | 71 ms, 6 compiles |
| WebGL slab | 15.9 ms | 10.3 ms |
| WebGL slab with label outlines | 24.0 ms | 11.5 ms |
| WebGPU slab | 36.0 ms | 30.2 ms |
| WebGPU, unchanged frame of 200 actors, CPU time | 9.8 ms | 4.5 ms |

All other steps took the same time or less, within the noise of 5 to 10 %.

Measured on their own:

| Case | Master | New |
| --- | --- | --- |
| WebGPU, camera move close to 100 000 points | 8.0 ms, 3.3 MB uploaded | 1.0 ms, nothing uploaded |
| WebGPU, 1 million unlit triangles | 32.1 MB | 28.1 MB, first frame with a third less CPU time |
| WebGL, 200 actors of which 180 are hidden | 1 | 0.4 |
| Resizing a view with an orientation marker | 2 renders | 1 render |

Against the old stack:

| Case | Old | New |
| --- | --- | --- |
| Setting an unchanged 4096 x 4096 compressed texture again | 170 ms | 11 ms |
| WebGL splats, 200 actors with a new order in each frame | 135 ms | 26.5 ms |
| WebGPU, new order of 1 million splats | 10.6 ms | 6.8 ms |
| WebGPU splats with table colors, unchanged frame | 122 ms, 64 MB uploaded | 1 ms, nothing uploaded |
| Point pick on a host canvas | 60 to 65 ms | 39 to 42 ms |
| Eye-dome lighting pass | 1 | 0.71 to 0.87 |

## Decisions for Paul

1. **Row 10:** a 3D view created without an orientation now starts at -Y with +Z up. That changes the first picture of such applications. Without d997fa6dff the rest of the row changes nothing visible.
2. **Row 32:** `vtkRenderTimerLog` follows the C++ class. `vtkWebGPUFrameTimer` in the renderer features does the same job, and tiled-vtkjs uses it. Upstream should get only one.
3. **Row 31:** `vtkTexture.setFlipY()` is new public API. The default changes nothing.
4. **Row 23:** an application that makes a new `vtkDataArray` for every streamed update now uploads the whole image. It should keep the array and call `dataChange()`.
5. **Row 19:** `getSourceDataAsync()` resolves to `false` when the device is lost, instead of never.
6. **Row 9:** the orientation marker no longer renders the view when the canvas changes size. An application that only calls `setSize()` has to render.
7. Textures with `interpolate` have had no mip levels on master since 2023, although the code asks for them. Restoring them changes pictures and takes a third more memory. Not changed here.
8. **Host canvas:** `captureNextImage()` with a size or scale rejects on a window with `manageCanvas: false`. Master only warns.
9. **Splats:** a bad `directColorArray` throws, a bad `pointOrder` only logs an error.

## Fork pull requests

- Superseded: #12, #14, #42, #43, #60. CI experiments: #9, #16 to #22, #24 to #26.
- #33 needs a redo on the current master.
- #68 and #70 are not ready. A volume and its slices stop sharing one texture (6 instead of 4 bytes per voxel), #70 uploads the whole volume 25 times in a stream of 32 slices, and cube maps throw. A better way: keep only the offset of #68, share it between the slice, reslice and curved planar mappers, and drop #70.
- The branch `upstream-webgpu-render-request-callback` should not be sent.
- Descriptions that no longer match the code: #31, #34, #44, #51, #52, #56, #63, #73, #74, #82, #85, #86, #87, #88, #89.
- "PR Checks" of #64 fails because 35b82f7e92 has a line of more than 100 characters. The commits on `upstream-candidates` are clean.

## Bugs that are still there

All of them are on master too.

- WebGPU volumes ignore the start of the extent, and the shadows of directional lights are cast the wrong way.
- WebGPU spheres and sticks keep the lighting, culling and shading of the first frame. With PBR their shader is invalid.
- 2D actors throw on WebGPU.
- Glyph lines are always one pixel wide on WebGL.
- WebGPU displaces a mesh by 0.71 of the height that WebGL uses.
- The attribute id of a WebGPU glyph pick is one too high.
- Deleting a view while `captureNextImage()` waits gives an unhandled TypeError.
- A volume in a view without an interactor throws.
- `vtkFieldData.addArray()` and `removeArray()` do not call `modified()`.
- The WebGPU reslice mapper treats two inputs as independent images, WebGL treats them as luminance and alpha.
- Meshes whose table colors have alpha zero hide what is behind them on WebGPU when they are drawn first.
