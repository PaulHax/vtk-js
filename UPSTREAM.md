# What to send upstream, and in which order

Commits are on `upstream-candidates` unless a table says otherwise. Its first 15 commits are copies of the pull requests that Paul had open upstream on 24 December, see "Kitware master has moved". "Needs" was tested by picking each row onto Kitware master 9377642b50 alone and with what it needs. Rows without an entry apply alone. The rows hold the commits up to 24 December. The fixes of 25 to 27 December are in a section of their own after the tables, which says where each of them goes.

## Before the first pull request

- **Open pull requests.** `scalar-texture-hash-and-removed-inputs` and `scalar-texture-precision` are open upstream. The second is stacked on the first, and both apply to today's Kitware master. Six of the new fixes belong into them, and seven correct pull requests that are merged by now. See "Fixes for pull requests that are open or merged upstream".
- **A newer base.** Both branches here start at 9377642b50 and conflict with today's Kitware master. Pick from them, do not merge them.
- **The branch of [#63](https://github.com/PaulHax/vtk-js/pull/63).** It still has the default view that decision 1 takes out of row 10.
- **Breaking changes.** There are to be none. 63 of the new fixes bring back what master offers and an earlier commit had changed or removed. They are marked with "keeps master" in the tables. Squash each of them before its row goes out, and read the message of the earlier commit again: some sentences there describe the behavior that is gone.

## Kitware master has moved

Master was at 941301420f on 27 December, ten commits after 9377642b50, the base of both branches here. The checks and times in `README.md` are against 9377642b50.

- Nine of the ten are Paul's. They replace f79915c92c, 1671a560a7, 8bd821f2d8, 1818e80a99, 82e704ed2d, 9d0a883c9c, 77d65ff1e6 and e63380733a, which are the same, and 5a3bf65964, which is newer there (b9adf0355c). Skip these nine commits.
- The other six of the first 15 commits are in the two pull requests that are still open.
- Every row below, with what it needs, applies to 941301420f as well, row 7 after the two open pull requests. That was tested by picking the commits. The tests were not run again there.

## Order

"Test helper" means that the tests use `countDifferingPixels()`. The first of those pull requests has to bring the change of `Sources/Testing/testUtils.js` from 63948ace3a, which applies to master alone.

## WebGL and core

| # | Pull request | What was wrong | Commits | Fork PR | Needs |
| --- | --- | --- | --- | --- | --- |
| 1 | Draw again after a failed shader build | A prop whose shader failed once never came back, and every later render threw. | [a912ea0c3f … f939d20def](https://github.com/PaulHax/vtk-js/compare/e63380733a...f939d20def) (5) | [#52](https://github.com/PaulHax/vtk-js/pull/52), [#53](https://github.com/PaulHax/vtk-js/pull/53) |  |
| 2 | Render again after a render throws | The view stayed frozen, or drew into a framebuffer that nobody sees. | [e321320e4d … de083dd325](https://github.com/PaulHax/vtk-js/compare/f939d20def...de083dd325) (4) | [#59](https://github.com/PaulHax/vtk-js/pull/59) | 1 |
| 3 | Draw again after a lost WebGL context | Every prop stayed black or missing once the context was back. | [8fc1cc9822](https://github.com/PaulHax/vtk-js/commit/8fc1cc9822), [57f0296ed7](https://github.com/PaulHax/vtk-js/commit/57f0296ed7) |  | 2, test helper |
| 4 | Curved planar slices: rebuild released textures | A slice threw after another prop replaced their shared lookup table. | [52234b9237](https://github.com/PaulHax/vtk-js/commit/52234b9237) | [#56](https://github.com/PaulHax/vtk-js/pull/56) | 1, which rebuilds the released shaders that its message also describes |
| 5 | Reslice mapper: cropped images and slabs | Cropped images were drawn at an offset, and slabs missed their last samples. | [ce1c4f0714 … 8a6fa600b7](https://github.com/PaulHax/vtk-js/compare/52234b9237...8a6fa600b7) (2) | [#64](https://github.com/PaulHax/vtk-js/pull/64) |  |
| 6 | Reslice mapper: release and share its GPU objects | Shader programs piled up with every new mapper, slab change and scroll step. | [86ab145024 … 16543af135](https://github.com/PaulHax/vtk-js/compare/8a6fa600b7...16543af135) (3) | [#45](https://github.com/PaulHax/vtk-js/pull/45) | 2, 5 |
| 7 | Images without scalars, inputs older than the last frame | Such images threw or kept the old slice, and an older input was not drawn. | [db443e5262](https://github.com/PaulHax/vtk-js/commit/db443e5262), [f9b125c955](https://github.com/PaulHax/vtk-js/commit/f9b125c955) | [#51](https://github.com/PaulHax/vtk-js/pull/51) | 6, the first 15 commits, test helper |
| 8 | Widgets: end the animations of deleted views | A removed widget or a deleted view left the others rendering for good. | [6019ef9a78 … f746a01e92](https://github.com/PaulHax/vtk-js/compare/db443e5262...f746a01e92) (4) | [#44](https://github.com/PaulHax/vtk-js/pull/44) |  |
| 9 | Resized views | The view flashed empty on each resize and rendered twice. | [a5d6eebd99 … faf5187e9d](https://github.com/PaulHax/vtk-js/compare/d997fa6dff...faf5187e9d) (4) | [#74](https://github.com/PaulHax/vtk-js/pull/74), [#73](https://github.com/PaulHax/vtk-js/pull/73) |  |
| 10 | View proxy camera | Observers saw poses that never existed, and in some orientations the axes in the corner were turned the wrong way. | [435121682a … 089aa6aee3](https://github.com/PaulHax/vtk-js/compare/f27e3c98c4...089aa6aee3) (2) | [#63](https://github.com/PaulHax/vtk-js/pull/63) |  |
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
- 7348d0aa4d with 1ff8ac355a: a pick between `captureNextImage()` and the next frame no longer gives a blank picture. Squash the two, because the first alone breaks captures of windows with child windows. Needs row 2 and the test helper.
- e2435336e8: the convolution and radial distortion passes draw every frame, not only the first. Needs row 2.
- 68bc2ecdc5: `setProperty()` of a prop marks it as modified. Its test needs row 20 on WebGPU.
- 128904c67c: a mesh gets its colors again when its scalars come back.

## WebGPU

| # | Pull request | What was wrong | Commits | Fork PR | Needs |
| --- | --- | --- | --- | --- | --- |
| 18 | Initialize the render window once, report failure | Renders and picks waited forever when WebGPU could not start. | [e9ac8db2e2 … 6ddf6b3f09](https://github.com/PaulHax/vtk-js/compare/0d88522399...6ddf6b3f09) (5) | [#87](https://github.com/PaulHax/vtk-js/pull/87) |  |
| 19 | Render again after a release or a lost device | The view stayed empty, picks found nothing, spheres and sticks ignored edits. | [a5362e8f34 … 95f5ead5c7](https://github.com/PaulHax/vtk-js/compare/6ddf6b3f09...95f5ead5c7) (6, without cc45900ce0, see decision 5) | [#86](https://github.com/PaulHax/vtk-js/pull/86) | 18 |
| 20 | Image slices | Slices vanished after a release, 16-bit label maps had outlines of the wrong thickness, moved images stayed in place. | [42d447d7d2 … da2679efaf](https://github.com/PaulHax/vtk-js/compare/95f5ead5c7...da2679efaf) (8) | [#85](https://github.com/PaulHax/vtk-js/pull/85) | 1, 2, 5, 6 |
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
| 32 | `vtkRenderTimerLog` | New: GPU time per render pass, as the C++ class of that name. | [71830f2c36](https://github.com/PaulHax/vtk-js/commit/71830f2c36) | [#82](https://github.com/PaulHax/vtk-js/pull/82) | 18, 12 |
| 33 | Camera test | Test only: off-center parallel projections. | [0d88522399](https://github.com/PaulHax/vtk-js/commit/0d88522399) |  |  |
| 34 | Fail tests on unexpected logs | Last, because every other branch has to log nothing unexpected first. | [3c3df12a13 … fa35e2ec59](https://github.com/PaulHax/vtk-js/compare/a3906f14d9...fa35e2ec59) (3) | [#61](https://github.com/PaulHax/vtk-js/pull/61) | all others |

Row 31 was `vtkTexture.setFlipY()`, which stays out, see decision 3.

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

Send them in this order. Commits 8 and 9 come before the point mappers because the typings of the mappers name them. After these 15 commits the branch has a copy of 1ff8ac355a (row 16), and then the fixes of 25 to 27 December.

## Fixes of 25 to 27 December

A review of both branches and the checks on real GPUs led to these commits. Each is a commit of its own on top of the branch. The last line of a message, "Belongs to", names the commit to squash it into. A fix with several rows or branches in the tables corrects several commits; split it by file or function. ca5186b6f7 and 3095b05b6e name two commits of the renderer features and change the code of both; split them too. The part of c23316a07c in `initializeOutputData()` goes with 8c300aaaf4, the rest with row 13. A commit id in the column "Row" stands for a fix in "Bugs of master". The bugs of master have no such line.

### Fixes for pull requests that are open or merged upstream

For the two that are open:

| Branch | Commit | Subject |
| --- | --- | --- |
| `scalar-texture-hash-and-removed-inputs` | [7e641ee652](https://github.com/PaulHax/vtk-js/commit/7e641ee652) | fix(OpenGL): upload all scalars when their data type changes with updated extents |
| `scalar-texture-hash-and-removed-inputs` | [b6b018edeb](https://github.com/PaulHax/vtk-js/commit/b6b018edeb) | docs(Rendering): say which changes updated extents have to cover |
| `scalar-texture-precision` | [4317c06d5b](https://github.com/PaulHax/vtk-js/commit/4317c06d5b) | fix(OpenGL): keep exact values in label maps that are sampled nearest |
| `scalar-texture-precision` | [31b304a029](https://github.com/PaulHax/vtk-js/commit/31b304a029) | fix(OpenGL/ImageCPRMapper): keep curved slices of float images smooth |
| `scalar-texture-precision` | [cc4431f42b](https://github.com/PaulHax/vtk-js/commit/cc4431f42b) | fix(OpenGL): keep the size preference when scalars change their data type |
| `scalar-texture-precision` | [00101966f9](https://github.com/PaulHax/vtk-js/commit/00101966f9) | fix(OpenGL): draw a texture that an application registered for its scalars |

Some of them need more than their branch:

- 7e641ee652 and b6b018edeb change lines that 4317c06d5b brought, so they need a version of their own on `scalar-texture-hash-and-removed-inputs`.
- `scalar-texture-precision` needs 7e641ee652 too, before cc4431f42b and 00101966f9.
- The tests of 4317c06d5b and 31b304a029 use `allowLogs()`, which only row 34 brings. Leave these lines out until then.

Both branches are newer than the copies here:

- `scalar-texture-hash-and-removed-inputs` has another text for `setUpdatedExtents()` than 2801220362.
- `scalar-texture-precision` has other versions of 2d7aafa4a5 and 77a1deb486. Its third commit, 3b1ad53d5e, fixes the same error as 8dce117c5d, so that one is not needed.

For those that are merged, as new pull requests:

| Merged branch | Commit | Subject |
| --- | --- | --- |
| `filterable-float-textures` | [e1b3f3438d](https://github.com/PaulHax/vtk-js/commit/e1b3f3438d) | perf(OpenGL/Texture): ask once whether the format of a texture can be filtered |
| `filterable-float-textures`, `texture-partial-upload-storage`, `texture-partial-upload-conversion` | [56567dddcf](https://github.com/PaulHax/vtk-js/commit/56567dddcf) | fix(Texture): keep float and resizable textures of applications as they were (keeps master) |
| `filterable-float-textures`, `texture-partial-upload-storage`, `texture-partial-upload-conversion` | [43ffd9e380](https://github.com/PaulHax/vtk-js/commit/43ffd9e380) | fix(OpenGL/Texture): keep float textures filterable and send filters to a kept handle |
| `filterable-float-textures`, `texture-partial-upload-storage`, `texture-partial-upload-conversion` | [c62e9ffd09](https://github.com/PaulHax/vtk-js/commit/c62e9ffd09) | fix(OpenGL/Texture): send the filters again for every upload that changes the format |
| `texture-partial-upload-storage` | [3dd56c2dca](https://github.com/PaulHax/vtk-js/commit/3dd56c2dca) | perf(OpenGL/Texture): choose no kind of storage when only a part of a volume is updated |
| `texture-partial-upload-storage` | [af4aac146a](https://github.com/PaulHax/vtk-js/commit/af4aac146a) | fix(OpenGL/Texture): choose the type again when updated extents need new storage |
| `webgpu-narrow-texture-sampling` | [8623b72247](https://github.com/PaulHax/vtk-js/commit/8623b72247) | refactor(WebGPU/CellArrayMapper): list the sampled material textures in a table |

- e1b3f3438d, 3dd56c2dca and 8623b72247 apply to Kitware master as they are.
- 56567dddcf, 43ffd9e380 and c62e9ffd09 conflict there, because master has a newer version of 5a3bf65964, b9adf0355c. Adapt them to it, as one pull request.
- Only the change of `Texture/index.js` in af4aac146a belongs here. The other two files are those of `scalar-texture-precision`.
- The tests of 43ffd9e380 and c62e9ffd09 use `allowLogs()`, which only row 34 brings. Leave these lines out until then.
- 55ba78659f, fb52f626f3 and 345aa4b379 also correct the merged `render-window-resource-users`: a texture or buffer that was released is reported as missing again. They are in the table of the rows, because most of them belongs there. Their changes of the render window, the image mapper and the curved planar mapper need a pull request of their own.
- 55b7476e11 is not needed: b9adf0355c already clamps in a loop. On devices that cannot filter 32-bit float textures, it also keeps values beyond the range of half float when a mapper prefers size over accuracy. The two branches here still clamp them.

### Fixes for the rows above

| Row | Commit | Subject |
| --- | --- | --- |
| 1 | [f34832e922](https://github.com/PaulHax/vtk-js/commit/f34832e922) | fix(OpenGL): draw with an updateShaders() that returns nothing (keeps master) |
| 1, 3, 7, 16, `render-window-resource-users` | [55ba78659f](https://github.com/PaulHax/vtk-js/commit/55ba78659f) | fix(OpenGL): keep what applications do with nodes and resources (keeps master) |
| 1, 3, 7, 16, `render-window-resource-users` | [fb52f626f3](https://github.com/PaulHax/vtk-js/commit/fb52f626f3) | fix(OpenGL): find out from the context whether it was lost |
| 1, 3, 7, 16, `render-window-resource-users` | [345aa4b379](https://github.com/PaulHax/vtk-js/commit/345aa4b379) | fix(OpenGL): leave color buffers that were taken out of a mesh to the application |
| 2 | [b23de419b4](https://github.com/PaulHax/vtk-js/commit/b23de419b4) | fix(RenderWindowInteractor): throw the error of a scene that stays broken once (keeps master) |
| 2 | [93ea412b5b](https://github.com/PaulHax/vtk-js/commit/93ea412b5b) | test(RenderWindowInteractor): draw the animation frames of the error tests in the test |
| 3 | [50d5427d01](https://github.com/PaulHax/vtk-js/commit/50d5427d01) | fix(RenderWindow): report statistics before a renderer is drawn |
| 3 | [40f56f4260](https://github.com/PaulHax/vtk-js/commit/40f56f4260) | test(OpenGL/RenderWindow): draw a restored volume with the same noise |
| 5 | [31b359cd4c](https://github.com/PaulHax/vtk-js/commit/31b359cd4c) | perf(OpenGL/ImageResliceMapper): skip the march through a slab where it shows no label |
| 5 | [acb89efea5](https://github.com/PaulHax/vtk-js/commit/acb89efea5) | test(OpenGL/ImageResliceMapper): fill labels with a value that every GPU rounds alike |
| 5 | [0d32deefa3](https://github.com/PaulHax/vtk-js/commit/0d32deefa3) | refactor(OpenGL/ImageResliceMapper): declare only what a slab of outlined labels uses |
| 5, 6, 21 | [079f73866b](https://github.com/PaulHax/vtk-js/commit/079f73866b) | fix(ImageResliceMapper): keep shaders of applications and thin SUM slabs working (keeps master) |
| 5, 6, 21 | [4e0cc4d44e](https://github.com/PaulHax/vtk-js/commit/4e0cc4d44e) | fix(OpenGL/ImageResliceMapper): rebuild shaders that render passes and removed code changed |
| 5, 6, 21 | [541a84f368](https://github.com/PaulHax/vtk-js/commit/541a84f368) | fix(OpenGL/ImageResliceMapper): rebuild shaders for subclasses of the translucent pass |
| 5, 6, 21 | [a47ad3a554](https://github.com/PaulHax/vtk-js/commit/a47ad3a554) | perf(OpenGL/ImageResliceMapper): look for custom shaders only after a slab or program change |
| 6 | [d696f03864](https://github.com/PaulHax/vtk-js/commit/d696f03864) | perf(OpenGL/ImageResliceMapper): set the geometry uniforms only when they change |
| 6 | [e306b2f156](https://github.com/PaulHax/vtk-js/commit/e306b2f156) | perf(OpenGL/ImageResliceMapper): keep the shaders and vertices when a slab changes |
| 7 | [7c937ebeb6](https://github.com/PaulHax/vtk-js/commit/7c937ebeb6) | refactor(OpenGL/PolyDataMapper): leave the time of the mapper to its helper |
| 7 | [29a35612e0](https://github.com/PaulHax/vtk-js/commit/29a35612e0) | fix(OpenGL): draw nothing for an image that was deleted |
| 7 | [b3dd8e5702](https://github.com/PaulHax/vtk-js/commit/b3dd8e5702) | fix(Rendering): ask inputs once for bounds when none of them has scalars |
| 7 | [5a4f057093](https://github.com/PaulHax/vtk-js/commit/5a4f057093) | fix(Rendering): take the bounds of volumes and slices from the first image (keeps master) |
| 8 | [c62d47309f](https://github.com/PaulHax/vtk-js/commit/c62d47309f) | fix(WidgetManager): keep the events of a removed widget as they were (keeps master) |
| 8, 9 | [b71c99eb24](https://github.com/PaulHax/vtk-js/commit/b71c99eb24) | fix(Widgets): fit a marker enabled in a hidden view and release the focus of removed widgets |
| 8 | [789a155898](https://github.com/PaulHax/vtk-js/commit/789a155898) | fix(WidgetManager): remove a focused widget that was deleted first without an error |
| 9 | [f10c2ff4e9](https://github.com/PaulHax/vtk-js/commit/f10c2ff4e9) | refactor(OrientationMarkerWidget): release the subscriptions in one place |
| 9 | [d57db0afe8](https://github.com/PaulHax/vtk-js/commit/d57db0afe8) | test(ViewProxy): give the resized view an orientation |
| 9 | [c712aa9e99](https://github.com/PaulHax/vtk-js/commit/c712aa9e99) | fix(OrientationMarkerWidget): draw a resized view that the application does not render (keeps master) |
| 9 | [982bea58e1](https://github.com/PaulHax/vtk-js/commit/982bea58e1) | fix(OrientationMarkerWidget): draw a resized view in all cases (keeps master) |
| 10 | [62d7c54a9b](https://github.com/PaulHax/vtk-js/commit/62d7c54a9b) | refactor(ViewProxy): apply the camera poses of an animation in one function |
| 10 | [035da91d28](https://github.com/PaulHax/vtk-js/commit/035da91d28) | fix(ViewProxy): accept options with a number as axis and an array as viewUp (keeps master) |
| 12 | [787fb18c4b](https://github.com/PaulHax/vtk-js/commit/787fb18c4b) | refactor(WebGPU/Device): drop the initial value of the private pipeline cache |
| 12 | [669530d213](https://github.com/PaulHax/vtk-js/commit/669530d213) | fix(WebGPU): keep the field names of the pipelines and draw callbacks (keeps master) |
| 13 | [9d706bcd70](https://github.com/PaulHax/vtk-js/commit/9d706bcd70) | fix(Algorithm): let a request update the filters downstream of it |
| 13 | [edbdd70bd3](https://github.com/PaulHax/vtk-js/commit/edbdd70bd3) | refactor(Algorithm): keep setInputConnection a plain assignment |
| 13 | [c59643f590](https://github.com/PaulHax/vtk-js/commit/c59643f590) | fix(Algorithm): run a filter again that a listener changed during its request |
| 13, 17, 952765004b, 8c300aaaf4 | [2b71bbd041](https://github.com/PaulHax/vtk-js/commit/2b71bbd041) | fix(DataModel): keep the methods and active arrays of applications |
| 14 | [d63d74293c](https://github.com/PaulHax/vtk-js/commit/d63d74293c) | fix(Points): keep the dimension when setNumberOfPoints gets none (keeps master) |
| 16 | [fda2ab339b](https://github.com/PaulHax/vtk-js/commit/fda2ab339b) | refactor(OpenGL/CellArrayBufferObject): remove an override without effect |
| 17 | [f9a5429d62](https://github.com/PaulHax/vtk-js/commit/f9a5429d62) | fix(TimeStepBasedAnimationHandler): keep getOriginalMetada() for old applications (keeps master) |
| 17 | [4b8f1bb77a](https://github.com/PaulHax/vtk-js/commit/4b8f1bb77a) | fix(LineIntegralConvolution2D): keep the misspelled numberOfSteps accessors (keeps master) |
| 17 | [a5504c756e](https://github.com/PaulHax/vtk-js/commit/a5504c756e) | fix(CircleContextRepresentation): take the pipeline by its former name too (keeps master) |
| 17 | [25fd3ce12e](https://github.com/PaulHax/vtk-js/commit/25fd3ce12e) | fix(CubeAxesActor): use the default labels when three are not given (keeps master) |
| 17 | [ae9c840cce](https://github.com/PaulHax/vtk-js/commit/ae9c840cce) | fix(BehaviorManager): leave the axes camera of a state where it is (keeps master) |
| 17 | [e604e68790](https://github.com/PaulHax/vtk-js/commit/e604e68790) | fix(ImplicitBoolean): subtract objects without functionValue again (keeps master) |
| 17 | [f3ad431804](https://github.com/PaulHax/vtk-js/commit/f3ad431804) | fix(XMLConverter): accept post-processors with the js extension again (keeps master) |
| 17 | [4b0e6d3ab7](https://github.com/PaulHax/vtk-js/commit/4b0e6d3ab7) | fix(WindowedSincPolyDataFilter): share the attributes of the input again (keeps master) |
| 17 | [da341850a1](https://github.com/PaulHax/vtk-js/commit/da341850a1) | Revert "fix(TimeStepBasedAnimationHandler): animate the renderer given to setScene" (keeps master) |
| 18 | [66fe8bde75](https://github.com/PaulHax/vtk-js/commit/66fe8bde75) | fix(WebGPU/RenderWindow): delete a view whose render pass is already deleted |
| 18 | [8a5b544190](https://github.com/PaulHax/vtk-js/commit/8a5b544190) | fix(WebGPU/RenderWindow): keep the callbacks, queued frames and passes of old applications (keeps master) |
| 18 | [84fd7ad9e5](https://github.com/PaulHax/vtk-js/commit/84fd7ad9e5) | fix(WebGPU/RenderWindow): accept a view class that makes its own device (keeps master) |
| 19 | [abe07f0696](https://github.com/PaulHax/vtk-js/commit/abe07f0696) | refactor(WebGPU/Volume): release the texture of a volume with one method |
| 19 | [c87d291c8f](https://github.com/PaulHax/vtk-js/commit/c87d291c8f) | test(WebGPU/HardwareSelector): expect a rejected pick when the device goes away |
| 21 | [ea75f84b49](https://github.com/PaulHax/vtk-js/commit/ea75f84b49) | fix(WebGPU/ImageResliceMapper): keep the mean of a slab beside a flat image |
| 22 | [56b4c518d4](https://github.com/PaulHax/vtk-js/commit/56b4c518d4) | refactor(WebGPU/Renderer): write the light count in one place |
| 22 | [dd3a00fbc1](https://github.com/PaulHax/vtk-js/commit/dd3a00fbc1) | fix(WebGPU/Renderer): write the light count with the camera again (keeps master) |
| 22 | [7a1a3ef00b](https://github.com/PaulHax/vtk-js/commit/7a1a3ef00b) | fix(WebGPU/Renderer): light meshes by the light getters of an application (keeps master) |
| 22 | [93deacad2e](https://github.com/PaulHax/vtk-js/commit/93deacad2e) | fix(Light): keep the transform matrix when the light type changes (keeps master) |
| 22, 77b4a092ef | [f69d8ab703](https://github.com/PaulHax/vtk-js/commit/f69d8ab703) | fix(WebGPU): cast volumes with a replaced quad and place lights by their own getters |
| 23 | [de31c9c309](https://github.com/PaulHax/vtk-js/commit/de31c9c309) | fix(WebGPU/TextureManager): stream new data arrays into one texture |
| 23 | [b2bbc631e8](https://github.com/PaulHax/vtk-js/commit/b2bbc631e8) | fix(WebGPU/TextureManager): write only the updated extents of a new data array (keeps master) |
| 24 | [fdf5d0fa61](https://github.com/PaulHax/vtk-js/commit/fdf5d0fa61) | refactor(WebGPU/Texture): take the upload type from the format table |
| 25 | [458dd5cc99](https://github.com/PaulHax/vtk-js/commit/458dd5cc99) | fix(WebGPU): draw vertex cells as one pixel with any line width |
| 25 | [7d807d81e3](https://github.com/PaulHax/vtk-js/commit/7d807d81e3) | fix(WebGPU): keep the crosses of vertex cells in plain meshes (keeps master) |
| 25 | [f832d751db](https://github.com/PaulHax/vtk-js/commit/f832d751db) | fix(WebGPU): keep the instance index of the glyph in shaders of an application (keeps master) |
| 26 | [8ee0ce0a7d](https://github.com/PaulHax/vtk-js/commit/8ee0ce0a7d) | fix(WebGPU/CellArrayMapper): give shaders of an application the normals of an unlit mesh (keeps master) |
| 27 | [8265594cc0](https://github.com/PaulHax/vtk-js/commit/8265594cc0) | fix(WebGPU/Actor): shift the vertices of application code as before (keeps master) |
| 27 | [0056a7af66](https://github.com/PaulHax/vtk-js/commit/0056a7af66) | fix(WebGPU/Actor): keep the shift right for actor nodes of an application (keeps master) |
| 28 | [2212f14b23](https://github.com/PaulHax/vtk-js/commit/2212f14b23) | perf(GLTFImporter): free the unused RGBA vertex colors with the importer |
| 28 | [f0decba312](https://github.com/PaulHax/vtk-js/commit/f0decba312) | fix(GLTFImporter): keep four components in the colors of opaque materials (keeps master) |

Pick the fixes of a row in the order of the branch, after the first 15 commits. Most then apply to their row, with what it needs and its earlier fixes. These do not, so they go out after the commits in the last column, or without the parts that conflict:

| Fix | Conflicts in | Other commits that changed these files before |
| --- | --- | --- |
| 55ba78659f | `OpenGL/ImageMapper/index.js` | 29a35612e0 |
| fb52f626f3 | `OpenGL/CellArrayBufferObject/index.js`, `OpenGL/RenderWindow/index.js`, `OpenGL/RenderWindow/test/testApplicationResources.js`, `OpenGL/SphereMapper/index.js` | 6019ef9a78, 71830f2c36, 1ff8ac355a, 3f79348ea0 |
| 345aa4b379 | `OpenGL/CellArrayBufferObject/index.js`, `OpenGL/CellArrayBufferObject/test/testBufferLifecycle.js`, `OpenGL/RenderWindow/index.js`, `OpenGL/RenderWindow/test/testApplicationResources.js`, `OpenGL/SphereMapper/index.js` | 6019ef9a78, 71830f2c36, 1ff8ac355a, 3f79348ea0 |
| b23de419b4 | `Core/RenderWindowInteractor/index.js`, `Core/RenderWindowInteractor/test/testRenderException.js` | fa35e2ec59, 2464fc7d95 |
| 93ea412b5b | `Core/RenderWindowInteractor/test/testRenderException.js` | fa35e2ec59, 2464fc7d95 |
| 079f73866b | `OpenGL/ImageResliceMapper/index.js` | db443e5262, 4317c06d5b, 00101966f9, f34832e922 |
| 4e0cc4d44e | `OpenGL/ImageResliceMapper/index.js`, `OpenGL/ImageResliceMapper/test/testApplicationShaders.js` | db443e5262, 4317c06d5b, 00101966f9, f34832e922 |
| 541a84f368 | `OpenGL/ImageResliceMapper/index.js`, `OpenGL/ImageResliceMapper/test/testApplicationShaders.js` | db443e5262, 4317c06d5b, 00101966f9, f34832e922 |
| a47ad3a554 | `OpenGL/ImageResliceMapper/index.js` | db443e5262, 4317c06d5b, 00101966f9, f34832e922 |
| d696f03864 | `OpenGL/ImageResliceMapper/index.js`, `OpenGL/RenderWindow/test/testOlderInputs.js` | db443e5262, f9b125c955 |
| e306b2f156 | `OpenGL/ImageResliceMapper/test/testSlabSampling.js` | 76cefa8505 |
| 29a35612e0 | `OpenGL/ImageCPRMapper/index.js` | 52234b9237, 31b304a029 |
| 5a4f057093 | `Core/ImageMapper/test/testMissingScalars.js` | 29a35612e0 |
| 789a155898 | `Core/WidgetManager/index.js` | de083dd325 |
| 669530d213 | `WebGPU/RenderEncoder/index.js` | 71830f2c36 |
| 2b71bbd041 | `DataModel/DataSetAttributes/index.js`, `DataModel/DataSetAttributes/test/testDataSetAttributes.js`, `Testing/testMacro.js`, `macros.js` | 9afa994d23, e7e4566ff3, fa35e2ec59, 952765004b, 8c300aaaf4, c23316a07c, 3fcf48e300 |
| 4b0e6d3ab7 | `General/WindowedSincPolyDataFilter/test/testWindowedSincPolyDataFilter.js` | 8c300aaaf4 |
| 8a5b544190 | `WebGPU/RenderWindow/index.js`, `WebGPU/RenderWindow/test/testInitialization.js` | 71830f2c36, fa35e2ec59, 3f79348ea0 |
| 84fd7ad9e5 | `WebGPU/RenderWindow/index.js`, `WebGPU/RenderWindow/test/testInitialization.js` | 71830f2c36, fa35e2ec59, 3f79348ea0 |
| abe07f0696 | `WebGPU/Volume/index.js` | db443e5262 |
| c87d291c8f | `Core/WidgetManager/test/testRenderException.js` | de083dd325 |
| f69d8ab703 | `WebGPU/VolumePass/index.js`, `WebGPU/VolumePass/test/testVolumePass.js` | 77b4a092ef, cccdfb6510, a5f29df395 |
| de31c9c309 | `Core/ImageProperty/index.d.ts`, `Core/VolumeProperty/index.d.ts` | 4317c06d5b, b6b018edeb |
| b2bbc631e8 | `Core/ImageProperty/index.d.ts`, `Core/VolumeProperty/index.d.ts`, `WebGPU/TextureManager/index.d.ts`, `WebGPU/TextureManager/index.js`, `WebGPU/TextureManager/test/testStreamedExtentsTarget.js`, `WebGPU/TextureManager/test/testTextureOwnership.js` | e8d1bedb82, 4317c06d5b, b6b018edeb, 6d7af084d2 |
| 8ee0ce0a7d | `WebGPU/CellArrayMapper/index.d.ts`, `WebGPU/CellArrayMapper/test/testCustomShaders.js` | f832d751db |
| 8265594cc0 | `WebGPU/CellArrayMapper/index.d.ts`, `WebGPU/CellArrayMapper/test/testCustomShaders.js` | f832d751db, 8ee0ce0a7d |
| 0056a7af66 | `WebGPU/Actor/index.js`, `WebGPU/Actor/test/testApplicationMappers.js` | 8265594cc0 |

- d696f03864 belongs with row 7, which needs row 6.
- The test of e306b2f156 is in a file that row 21 moves to `Sources/Rendering/Core/ImageResliceMapper/test/`.
- The tests of 9d706bcd70 and 8a5b544190 use `allowLogs()`, which only row 34 brings. Leave these lines out until then.

### Bugs of master, one pull request each

| Commit | Subject | What was wrong | Needs |
| --- | --- | --- | --- |
| [ca3aa9e775](https://github.com/PaulHax/vtk-js/commit/ca3aa9e775) | fix(WebGPU/ForwardPass): multiply colors by alpha once on the way to the canvas | Translucent pixels on a transparent canvas and the smoothed edges of overlays were too dark. | 18 and 28 for its tests |
| [77b4a092ef](https://github.com/PaulHax/vtk-js/commit/77b4a092ef) with [a5f29df395](https://github.com/PaulHax/vtk-js/commit/a5f29df395) (keeps master) with [147425768e](https://github.com/PaulHax/vtk-js/commit/147425768e) | fix(WebGPU/VolumePass): draw the volumes of every renderer | With two renderers, or with more volumes than one draw can sample, some volumes were missing or had the wrong shape. | 18, test helper, and `createVolume()` in `Sources/Testing/renderTestUtils.js` from 559d3d49e3 of 2. Before a5f29df395: the fix for the edge of the view (cccdfb6510). Before 147425768e: 22 and f69d8ab703 |
| [3f79348ea0](https://github.com/PaulHax/vtk-js/commit/3f79348ea0) with [a13897475a](https://github.com/PaulHax/vtk-js/commit/a13897475a) (keeps master) with [6041f64543](https://github.com/PaulHax/vtk-js/commit/6041f64543) (keeps master) with [630309d5f1](https://github.com/PaulHax/vtk-js/commit/630309d5f1) (keeps master) | fix(RenderWindow): finish every capture at its own size | Captures that waited at the same time returned a wrong size or never settled. Deleting the view gave an unhandled TypeError. | 1, 2, 12, 18, 19, 32, 7348d0aa4d; 9 for a test |
| [2464fc7d95](https://github.com/PaulHax/vtk-js/commit/2464fc7d95) | fix(RenderWindowInteractor): keep animating when a frame rate listener throws | An error in a listener of the frame rate froze the animation. | 2; without 34, the import lines of its test conflict |
| [cccdfb6510](https://github.com/PaulHax/vtk-js/commit/cccdfb6510) | fix(WebGPU/VolumePass): draw small ray casts up to the edge of the view | While the camera moved, a volume faded out at the right and bottom edge of the view. | the fix for the volumes of every renderer |
| [f71231e060](https://github.com/PaulHax/vtk-js/commit/f71231e060) | perf(WebGPU/HardwareSelector): free the readback buffers of a pick at once | Each pick in a view of 1920 x 1080 left 33 to 41 MB of GPU memory to the garbage collector. | 18, 19. Conflicts in `HardwareSelector/index.js` without cc45900ce0, which stays out: add the lines that destroy the buffers by hand |
| [952765004b](https://github.com/PaulHax/vtk-js/commit/952765004b) with [3fcf48e300](https://github.com/PaulHax/vtk-js/commit/3fcf48e300) (keeps master) with [a3bb96a52c](https://github.com/PaulHax/vtk-js/commit/a3bb96a52c) | fix(DataSetAttributes): forget the active arrays on initialize | A mesh could be colored by its normals after a filter had run again. |  |
| [8c300aaaf4](https://github.com/PaulHax/vtk-js/commit/8c300aaaf4) with [c23316a07c](https://github.com/PaulHax/vtk-js/commit/c23316a07c) (keeps master) with [a61aba5002](https://github.com/PaulHax/vtk-js/commit/a61aba5002) | fix(macros): keep the points and cells of an earlier input | A mesh went blank after a filter that had processed it got another input. | 11, 13; 84e6dcaab7 of 17 for its test |
| [ae08206f76](https://github.com/PaulHax/vtk-js/commit/ae08206f76) with [93bdd45ddd](https://github.com/PaulHax/vtk-js/commit/93bdd45ddd) (keeps master) | feat(Texture): add mipmap to give WebGL textures mip levels | WebGL textures lost their mip levels in 2023, so a texture that is drawn small flickers. The new setting is off by default, see decision 7. | test helper |

### Fixes for the renderer features, only on `renderer-features-next`

The number is that of the commit in "Renderer features". `renderer-features-next` also has a copy of every commit of the three tables above.

Fourteen of these fixes also change files that a later commit of the series brings: 55db8a4589 and 9991a9a10f (3), 225c9f6426, 5a910393e4 and 7dcdc513cc (6), b47df2fb93 (10), 41590204a1, e030f1ab26 and 381c870b69 (11), 938eb19458 (12), 189df78bc7, 8c4fe5401b and 2d1c268ee0 (13), ea66952cb4 (12, 13 and 14). Put these parts into the later commit. They are tests, documentation and typings, except in b47df2fb93, which changes one line of the point mapper, and in ea66952cb4, which changes the shaders of the splats and the eye-dome lighting pass.

| # | Commit | Subject |
| --- | --- | --- |
| 1 | [da0a021eb5](https://github.com/PaulHax/vtk-js/commit/da0a021eb5) | test(OpenGL/Texture): draw compressed textures on a real context |
| 1 | [7c2ab7943d](https://github.com/PaulHax/vtk-js/commit/7c2ab7943d) | refactor(OpenGL/Texture): look up compressed formats in a table |
| 1 | [ef8b51d2c9](https://github.com/PaulHax/vtk-js/commit/ef8b51d2c9) | fix(Texture): keep the other sources of a texture that gets an input (keeps master) |
| 1 | [f18f67110b](https://github.com/PaulHax/vtk-js/commit/f18f67110b) | fix(OpenGL/Texture): keep the levels that an application chose for a texture (keeps master) |
| 1 | [77e9d45006](https://github.com/PaulHax/vtk-js/commit/77e9d45006) | test(OpenGL/Texture): read the levels of a texture that Firefox does not clamp |
| 2 | [7c685311e5](https://github.com/PaulHax/vtk-js/commit/7c685311e5) | fix(OpenGL/PolyDataMapper): upload an older input when geometry is prepared |
| 2 | [b3a44f7f69](https://github.com/PaulHax/vtk-js/commit/b3a44f7f69) | refactor(OpenGL): share the code that prepares and draws a mesh and its glyphs |
| 2 | [9991a9a10f](https://github.com/PaulHax/vtk-js/commit/9991a9a10f) | fix(OpenGL/RenderWindow): warn about a capture that would resize a canvas of the application (keeps master) |
| 2 | [52761f3adc](https://github.com/PaulHax/vtk-js/commit/52761f3adc) | fix(OpenGL/Actor): traverse hidden actors again (keeps master) |
| 2 | [55db8a4589](https://github.com/PaulHax/vtk-js/commit/55db8a4589) | fix(OpenGL/RenderWindow): declare getContext() only for a window on a host canvas (keeps master) |
| 3 | [2da05c0c69](https://github.com/PaulHax/vtk-js/commit/2da05c0c69) | fix(OpenGL/ForwardPass): accept passes with three arguments in the types |
| 3 | [c3710e3e00](https://github.com/PaulHax/vtk-js/commit/c3710e3e00) | refactor(OpenGL/ExternalContextRenderer): reuse the renderer typings |
| 3 | [0a9d59f2ef](https://github.com/PaulHax/vtk-js/commit/0a9d59f2ef) | fix(OpenGL/RenderWindow): release the programs and pick buffers of a deleted window |
| 3 | [0b8b1a251d](https://github.com/PaulHax/vtk-js/commit/0b8b1a251d) | fix(OpenGL/ExternalContextRenderWindow): draw widgets in their CSS size on a dense display |
| 3 | [55bcfa2421](https://github.com/PaulHax/vtk-js/commit/55bcfa2421) | fix(OpenGL/ExternalContextRenderWindow): draw into a host framebuffer with several targets |
| 3 | [0023787cd3](https://github.com/PaulHax/vtk-js/commit/0023787cd3) | fix(OpenGL/ExternalContextRenderWindow): hide translucent actors and volumes behind the host |
| 3 | [49abc90c4b](https://github.com/PaulHax/vtk-js/commit/49abc90c4b) | test(OpenGL/ExternalContextRenderWindow): allow a rounding step between two equal frames |
| 3 | [d4d5330816](https://github.com/PaulHax/vtk-js/commit/d4d5330816) | refactor(OpenGL/ExternalContextRenderWindow): remove checks that are always true |
| 3 | [0fbe791768](https://github.com/PaulHax/vtk-js/commit/0fbe791768) | fix(OpenGL/RenderWindow): keep the selector of a deleted window usable (keeps master) |
| 3 | [1299f60c09](https://github.com/PaulHax/vtk-js/commit/1299f60c09) | fix(OpenGL/ViewNodeFactory): share the overrides of all factories again (keeps master) |
| 3 | [1b41da0192](https://github.com/PaulHax/vtk-js/commit/1b41da0192) | fix(OpenGL/HardwareSelector): take the maximum ids that an application sets (keeps master) |
| 4 | [e22d1a626d](https://github.com/PaulHax/vtk-js/commit/e22d1a626d) | fix(WebGPU/Configuration): accept GPUSupportedLimits as required limits again (keeps master) |
| 4 | [54864aa70a](https://github.com/PaulHax/vtk-js/commit/54864aa70a) | docs(WebGPU/Configuration): say what limits of an adapter do as required limits (keeps master) |
| 5 | [c571902c61](https://github.com/PaulHax/vtk-js/commit/c571902c61) | fix(WebGPU/RenderWindow): recover with the configuration a listener sets |
| 5 | [2d986d1f84](https://github.com/PaulHax/vtk-js/commit/2d986d1f84) | fix(WebGPU/VolumePass): keep a volume behind meshes from its first async frame |
| 5 | [d9fc1b72de](https://github.com/PaulHax/vtk-js/commit/d9fc1b72de) | refactor(WebGPU): shorten the bound state and the frame timer code |
| 5 | [3315e4deba](https://github.com/PaulHax/vtk-js/commit/3315e4deba) | refactor(WebGPU/SimpleMapper): return early when the pipeline is ready |
| 5 | [225c9f6426](https://github.com/PaulHax/vtk-js/commit/225c9f6426) | refactor(WebGPU): measure GPU times with vtkRenderTimerLog only |
| 5 | [5a910393e4](https://github.com/PaulHax/vtk-js/commit/5a910393e4) | fix(WebGPU/RenderWindow): return the size of the readback buffer with the pixels again (keeps master) |
| 5 | [df6dd4a608](https://github.com/PaulHax/vtk-js/commit/df6dd4a608) | fix(WebGPU/RenderEncoder): bind again after an application had the pass handle (keeps master) |
| 5 | [7dcdc513cc](https://github.com/PaulHax/vtk-js/commit/7dcdc513cc) | fix(WebGPU/RenderWindow): read pixels from the color texture again (keeps master) |
| 6 | [6779fa5657](https://github.com/PaulHax/vtk-js/commit/6779fa5657) | perf(WebGPU/ForwardPass): overwrite the canvas instead of clearing it first |
| 6 | [2d1c268ee0](https://github.com/PaulHax/vtk-js/commit/2d1c268ee0) | fix(WebGPU/ForwardPass): start every frame with a transparent color texture |
| 6 | [ea66952cb4](https://github.com/PaulHax/vtk-js/commit/ea66952cb4) | fix(WebGPU/Renderer): draw a reduced image on whole pixels |
| 6 | [09cbb82935](https://github.com/PaulHax/vtk-js/commit/09cbb82935) | fix(WebGPU/VolumePassFSQ): keep thin label outlines whole in a small ray cast |
| 6 | [4c0d0c18df](https://github.com/PaulHax/vtk-js/commit/4c0d0c18df) | refactor(WebGPU): shorten the forward, source-over and renderer code |
| 6 | [a6e08d8902](https://github.com/PaulHax/vtk-js/commit/a6e08d8902) | fix(WebGPU): keep the width of label outlines and cuts in a reduced image |
| 6 | [322fdbabb0](https://github.com/PaulHax/vtk-js/commit/322fdbabb0) | fix(WebGPU/ForwardPass): keep the type that getTranslucentPass() has on master (keeps master) |
| 6 | [70e6ca5f44](https://github.com/PaulHax/vtk-js/commit/70e6ca5f44) | fix(WebGPU/ForwardPass): return the default translucent pass type without a parameter (keeps master) |
| 6 | [4b01a2aa9d](https://github.com/PaulHax/vtk-js/commit/4b01a2aa9d) | fix(WebGPU/ForwardPass): keep passes and trails of applications working (keeps master) |
| 6 | [1733163008](https://github.com/PaulHax/vtk-js/commit/1733163008) | fix(WebGPU/Renderer): set the image uniforms for an updateUBO() of an application (keeps master) |
| 6 | [9dcbf80ab8](https://github.com/PaulHax/vtk-js/commit/9dcbf80ab8) | fix(WebGPU/VolumePassFSQ): outline labels in a volume pass of an application (keeps master) |
| 6 | [07c0998ef6](https://github.com/PaulHax/vtk-js/commit/07c0998ef6) | fix(WebGPU/ForwardPass): use the final blit of applications as they changed it |
| 6 | [a58b26054d](https://github.com/PaulHax/vtk-js/commit/a58b26054d) | fix(WebGPU/ForwardPass): see settings of the final blit that were changed in place |
| 7 | [9d8eccc9a0](https://github.com/PaulHax/vtk-js/commit/9d8eccc9a0) | fix(Mapper): map scalars only when they change and save them once |
| 7 | [420ec673d0](https://github.com/PaulHax/vtk-js/commit/420ec673d0) | fix(WebGPU/PolyDataMapper): color by an array that is added later |
| 7 | [c401bab00a](https://github.com/PaulHax/vtk-js/commit/c401bab00a) | fix(WebGPU/CellArrayMapper): redraw a mesh when any cube map face is edited |
| 7 | [630a4a1ff8](https://github.com/PaulHax/vtk-js/commit/630a4a1ff8) | refactor(WebGPU/CellArrayMapper): list the inputs of a draw once |
| 7 | [9ccce304a6](https://github.com/PaulHax/vtk-js/commit/9ccce304a6) | perf(WebGPU): keep glyph uniforms and cell colors that did not change |
| 7 | [301183364a](https://github.com/PaulHax/vtk-js/commit/301183364a) | perf(WebGPU): bind the buffers of spheres and sticks only after a change |
| 7 | [754e545dc6](https://github.com/PaulHax/vtk-js/commit/754e545dc6) | perf(WebGPU/Actor): ask an actor once in a frame whether it is opaque |
| 7 | [b47df2fb93](https://github.com/PaulHax/vtk-js/commit/b47df2fb93) | fix(Mapper): map scalars again when an application resets colorBuildString (keeps master) |
| 7 | [5bd4f5f34b](https://github.com/PaulHax/vtk-js/commit/5bd4f5f34b) | fix(WebGPU): let nodes of an application take part in every frame (keeps master) |
| 7 | [5c530d5562](https://github.com/PaulHax/vtk-js/commit/5c530d5562) | fix(WebGPU/PolyDataMapper): set up cell array mappers that someone changed (keeps master) |
| 7 | [20999ae84c](https://github.com/PaulHax/vtk-js/commit/20999ae84c) | perf(WebGPU/CellArrayMapper): look for replaced methods only in classes of an application |
| 7 | [7950b77474](https://github.com/PaulHax/vtk-js/commit/7950b77474) | perf(WebGPU/CellArrayMapper): read the inputs of a first draw only once |
| 8 | [ecc7ff7e87](https://github.com/PaulHax/vtk-js/commit/ecc7ff7e87) | refactor(WebGPU): share the buffer limit and the typings of the page storages |
| 9, 12 | [ca5186b6f7](https://github.com/PaulHax/vtk-js/commit/ca5186b6f7) | fix(WebGPU/PointGaussianMapper): measure the re-sort distance from the last sorted eye |
| 9 | [938eb19458](https://github.com/PaulHax/vtk-js/commit/938eb19458) | fix(WebGPU/PointGaussianMapper): sort while splats stream in close to the budget |
| 9 | [36f8513ad4](https://github.com/PaulHax/vtk-js/commit/36f8513ad4) | perf(WebGPU/PointGaussianMapper): sum the bins of the depth sort without a full scan |
| 10 | [41590204a1](https://github.com/PaulHax/vtk-js/commit/41590204a1) | fix(PointGaussianMapper): count points without cells or input data |
| 10 | [c40b869514](https://github.com/PaulHax/vtk-js/commit/c40b869514) | fix(Picker): pick past prepared point pages and point sets |
| 10 | [e030f1ab26](https://github.com/PaulHax/vtk-js/commit/e030f1ab26) | fix(PointGaussianMapper): map the colors again when the input is modified |
| 10 | [381c870b69](https://github.com/PaulHax/vtk-js/commit/381c870b69) | perf(PointGaussianMapper): keep the WebGL shaders when another order is set |
| 10 | [650db9d5de](https://github.com/PaulHax/vtk-js/commit/650db9d5de) | fix(PointGaussianMapper): log strings as colors instead of throwing (keeps master) |
| 11 | [ce4ae1c328](https://github.com/PaulHax/vtk-js/commit/ce4ae1c328) | fix(OpenGL/PointGaussianMapper): draw nothing when the splat shader does not build |
| 11 | [226ad5fffd](https://github.com/PaulHax/vtk-js/commit/226ad5fffd) | fix(OpenGL/PointGaussianMapper): draw prepared textures without the old coordinate shift |
| 11 | [103b555355](https://github.com/PaulHax/vtk-js/commit/103b555355) | perf(OpenGL/PointGaussianMapper): free its own textures while prepared ones are in use |
| 11 | [a76c1326a1](https://github.com/PaulHax/vtk-js/commit/a76c1326a1) | fix(OpenGL/PointGaussianMapper): do not take a failed buffer build for a finished one |
| 11 | [4edad319b4](https://github.com/PaulHax/vtk-js/commit/4edad319b4) | fix(OpenGL/PointGaussianMapper): upload point textures without premultiplying by alpha |
| 11 | [c39aa636b2](https://github.com/PaulHax/vtk-js/commit/c39aa636b2) | refactor(OpenGL/PointGaussianMapper): pack the colors of both draw modes in one place |
| 11 | [8f83e92a0e](https://github.com/PaulHax/vtk-js/commit/8f83e92a0e) | perf(OpenGL/PointGaussianMapper): check and allocate less for a point order |
| 11 | [abb846e488](https://github.com/PaulHax/vtk-js/commit/abb846e488) | fix(OpenGL/PointSpriteMapper): draw every small round point |
| 11 | [4c90cee7ca](https://github.com/PaulHax/vtk-js/commit/4c90cee7ca) | fix(PointGaussianMapper): log an error for bad splat data instead of throwing in WebGL |
| 11 | [d4138f83b9](https://github.com/PaulHax/vtk-js/commit/d4138f83b9) | fix(PointGaussianMapper): draw with an updateShaders() that returns nothing in WebGL (keeps master) |
| 12 | [829d14522d](https://github.com/PaulHax/vtk-js/commit/829d14522d) | fix(WebGPU/PointGaussianMapper): draw no order that a shared sorter has lost |
| 12 | [be9e21f4e5](https://github.com/PaulHax/vtk-js/commit/be9e21f4e5) | fix(WebGPU/PointGaussianMapper): use the camera's model transform to sort and shade splats |
| 12 | [189df78bc7](https://github.com/PaulHax/vtk-js/commit/189df78bc7) | fix(WebGPU/PointGaussianMapper): keep the input layout until point pages are ready |
| 12 | [8c4fe5401b](https://github.com/PaulHax/vtk-js/commit/8c4fe5401b) | fix(WebGPU/PointGaussianMapper): color all points from one tuple and none from too few |
| 12, 13 | [3095b05b6e](https://github.com/PaulHax/vtk-js/commit/3095b05b6e) | fix(WebGPU/PointGaussianMapper): draw every point at least one rendered pixel wide |
| 12 | [7d0b38283d](https://github.com/PaulHax/vtk-js/commit/7d0b38283d) | fix(WebGPU): register the point Gaussian mapper in the browser bundle |
| 12 | [b206731c47](https://github.com/PaulHax/vtk-js/commit/b206731c47) | perf(WebGPU/PointGaussianMapper): do less work per splat vertex and fragment |
| 12 | [03b957da59](https://github.com/PaulHax/vtk-js/commit/03b957da59) | perf(WebGPU/PointGaussianMapper): store fixed-size points in 16 bytes, as sprites |
| 12 | [d7399aaca8](https://github.com/PaulHax/vtk-js/commit/d7399aaca8) | refactor(WebGPU/PointGaussianMapper): write repeated steps of the mapper once |
| 12 | [4fca084566](https://github.com/PaulHax/vtk-js/commit/4fca084566) | fix(WebGPU/PointGaussianMapper): check splat data and name its errors as in WebGL |
| 13 | [9ba244a929](https://github.com/PaulHax/vtk-js/commit/9ba244a929) | fix(WebGPU/PointSpriteMapper): draw every small round point |
| 13 | [254ca6b00a](https://github.com/PaulHax/vtk-js/commit/254ca6b00a) | fix(WebGPU): register the point sprite mapper in the browser bundle |
| 13 | [0bb7f5c41e](https://github.com/PaulHax/vtk-js/commit/0bb7f5c41e) | perf(WebGPU/PointSpriteMapper): compute disc coordinates only for round points |

## Speed with a software renderer, before these fixes

`README.md` has the times on real GPUs.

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

Against the old stack:

| Case | Old | New |
| --- | --- | --- |
| Setting an unchanged 4096 x 4096 compressed texture again | 170 ms | 11 ms |
| WebGL splats, 200 actors with a new order in each frame | 135 ms | 26.5 ms |
| WebGPU, new order of 1 million splats | 10.6 ms | 6.8 ms |
| WebGPU splats with table colors, unchanged frame | 122 ms, 64 MB uploaded | 1 ms, nothing uploaded |
| Point pick on a host canvas | 60 to 65 ms | 39 to 42 ms |
| Eye-dome lighting pass | 1 | 0.71 to 0.87 |

## What was decided

Paul decided the nine open questions on 26 December. The general rule is: no breaking changes. "Leave out" means that the commit stays in the history of the branches, together with the commit that takes it back, but does not go upstream.

1. **Default view (row 10):** a view that is created without an orientation keeps the first picture of master. Leave out d997fa6dff and 9737f7d591. The change is on its own branch, [`view-proxy-default-view`](https://github.com/PaulHax/vtk-js/compare/089aa6aee3...view-proxy-default-view), and needs the other two commits of the row.
2. **GPU timers (row 32):** `vtkRenderTimerLog`, as in C++ VTK. `vtkWebGPUFrameTimer` does the same job and stays on the fork, because tiled-vtkjs uses it. Squash 225c9f6426, which removes it, into number 5 of the renderer features, and leave out 27f6da23fe, which brings it back.
3. **`vtkTexture.setFlipY()` (row 31):** not wanted, because the C++ class has no such method. Leave out e8d1bedb82 and 6d7af084d2.
4. **Streamed updates (row 23):** an application that keeps its array and calls `setUpdatedExtents()` still uploads only the changed part, with WebGL and WebGPU. On WebGPU, a new `vtkDataArray` around the same typed array is patched as well, and other new values go into the same texture, so that a stream needs no more memory with every update (de31c9c309). The crash with WebGL is real: on 9377642b50, a volume or a reslice mapper throws "Cannot read properties of undefined (reading 'oglObject')" when a new array comes together with updated extents. 9d0a883c9c fixes it with a full upload and brings the test. It is on Kitware master since 27 December, as 941301420f.
5. **`getSourceDataAsync()` (rows 18 and 19):** it resolves to `false` when WebGPU cannot start, and it still rejects when the device is lost during a pick. Leave out cc45900ce0 and d79ba85c6a. c87d291c8f tests the rejection.
6. **Orientation marker (row 9):** it still renders the view each time the canvas changes its size, as on master (c712aa9e99, 982bea58e1).
7. **Mip levels on WebGL:** `vtkTexture` has a new setting `mipmap`, which is off by default and needs `interpolate`, as in C++ VTK (ae08206f76). Pictures stay the same without it.
8. **`captureNextImage()` with a size or a scale on a window with `manageCanvas: false`:** it warns and captures the current size, as on master (9991a9a10f).
9. **Bad splat data:** a bad `directColorArray` or `pointOrder` logs an error and draws nothing, with WebGL and WebGPU (4c90cee7ca, 4fca084566).

One more commit stays out by the general rule: ad305a3866, with da341850a1, let `setScene()` of `vtkTimeStepBasedAnimationHandler` register the renderer. Then every time step replaced the camera and the background of applications that handle them on their own.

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
- WebGPU displaces a mesh by 0.71 of the height that the displacement texture and its factor give. WebGL has no displacement.
- The attribute id of a WebGPU glyph pick is one too high.
- A volume in a view without an interactor throws.
- `vtkFieldData.addArray()` and `removeArray()` do not call `modified()`.
- The WebGPU reslice mapper treats two inputs as independent images, WebGL treats them as luminance and alpha.
- Meshes whose table colors have alpha zero hide what is behind them on WebGPU when they are drawn first.
