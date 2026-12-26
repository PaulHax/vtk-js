# WebGPU point Gaussian mapper

Import a Geometry or All rendering profile and use `vtkPointGaussianMapper`
with a `WebGPU` view. The native view renders one quad per Gaussian with
perspective or parallel projection, isotropic or quaternion-oriented scales,
scalar scale and opacity functions, mapped point colors or Float32 RGBA, the
low-pass covariance filter, and the actor transform and opacity. With
`scaleFactor` zero, the quads have the actor's point size in pixels, and at
least that of one rendered pixel.

With splatting enabled, `pointOrder` selects and sequences Uint32 point ids
without repacking the tuple buffer. Non-emissive splats participate in
WebGPU's weighted order-independent translucency and use the opaque depth
buffer. For caller-ordered source-over blending, install the [source-over pass](../SourceOverTranslucentPass/api.md).
Emissive opaque-pass splats accumulate additively after ordinary opaque draws
and do not write depth.

Input that cannot be drawn logs an error once and draws nothing until it is
corrected, as in WebGL. The rest of the scene is drawn.

The native mapper uploads the input arrays into its own GPU buffers: 64 bytes
per point, or 16 when `scaleFactor` is zero and the three-component points have
neither an opacity array nor a `directColorArray`.
A changed order uploads only the point ids. Input tuple modifications
repack the tuple buffer. For streamed tiles, `setPreparedPointPages` draws
from caller-written [page storage](../GaussianPageStorage/api.md) instead,
with subrange writes, page ranges or a slot order, and per-page translations
that keep camera moves from rewriting tuples. Point sprite mappers can draw
16-byte tuples from [point page storage](../PointPageStorage/api.md)
instead. This backend has no custom GLSL,
OpenGL-prepared texture access or clipping-plane support. A hardware selection
does not draw the points, so it picks what is behind them.

For finite-support reconstruction data, enable `usePowerOpacity`. Each splat's
input opacity comes from its opacity array, direct Float32 RGBA alpha, or
prepared tuple opacity. Prepared pages use the position tuple's opacity
component. When packing pages, omitted opacities default to one and the RGBA
alpha channel is unused. The kernel clamps input opacity to [0, 1000]. For
opacity at most one, alpha is opacity times the Gaussian falloff within a radius of three
standard deviations. Above one, alpha is `1 - (1 - gaussian) ** opacity` within
`3 + 0.7 * (sqrt(1 + e * log(opacity)) - 1)` standard deviations. The actor
opacity multiplies the resulting alpha, and the kernel defines the quad's
bounds. The setting defaults to false and leaves point sprites and OpenGL
behavior unchanged.

With a zero low-pass filter, the Gaussian vertex shader can reject a quad
whose projected footprint lies entirely outside the viewport. This adds a
bound check and can save orientation and covariance work on offscreen
splats. The same number of instances is submitted, so the check does not
reduce sorting, uploads, or draw instance counts.

## Splat footprint options

These mapper settings apply to WebGPU splats with a nonzero `scaleFactor`.
They have no effect on point sprites or OpenGL, and their defaults leave
rendering unchanged.

Set `alphaCutoff` to trim quads and discard fragments below an opacity
threshold. A splat whose peak falls below it disappears. Try `1 / 255`
for 8-bit color or leave the default of zero to draw the whole quad.

The radius cannot exceed `boundScale` or the power kernel support.
For power opacity `o`, let `c` be the threshold divided by the actor
and range opacities. The radius in standard deviations is
`sqrt(-2 * log(g))`. Use `g = c / o` when `o <= 1` and
`g = 1 - (1 - c) ** (1 / o)` otherwise.

`screenDilation` adds a variance, in square pixels, to each splat's projected
covariance, so splats smaller than a pixel are filtered instead of aliased;
0.3 is the usual value. With `screenDilationCompensation`, the default,
the splat's opacity is scaled by the ratio of its projected footprint area
before and after dilation, so the widened splat keeps its integrated opacity
instead of thickening. Compensation does not apply to power opacity, and a
compensated alpha below `alphaCutoff` skips the splat. The default 0 adds
nothing.

`minimumPixelRadius` skips splats whose drawn quad, after the bound and any
dilation, has a half extent along its major axis smaller than that many
pixels. Skipped splats still count as instances and are still sorted. The
default 0 skips none.

## Range opacity for prepared pages

`rangeOpacities`, a `Float32Array` with one value in [0, 1] per range of
`ranges`, multiplies the alpha of each range's splats, after the actor
opacity. The value is stored with the page's translation and looked up by
page, so ranges that share a page must share their value. A range at zero
draws no fragments.

```js
mapper.setPreparedPointPages({
  storage,
  ranges,
  gpuSort,
  rangeOpacities: Float32Array.of(1, fade),
});
```

To change the values, publish a new prepared object with a new array and
the same `ranges` and `gpuSort` objects. That uploads sixteen bytes per
page, rewrites no tuple and does not sort again, so a host can fade one
set of tiles out while another fades in. With `usePowerOpacity`, the value
multiplies the alpha the kernel produces and leaves the kernel's shape
alone. An alpha below `alphaCutoff` after the multiplication is skipped.
Point page storage does not take range opacities.

## View-dependent color

At degrees 1 to 3, the vertex shader normalizes the eye-to-splat vector
in the [page basis](../GaussianPageStorage/api.md). Each channel gains
`sum(Y_i(direction) * coefficient_i / 128)` with a lower bound of zero
on the final color. KHR and SPZ order begins with `0.4886 * (-y, z, -x)`.
Degree 0 uses the original bindings.

## GPU sorting for prepared pages

With a WebGPU ForwardPass and the source-over translucent pass, set
`gpuSort: {}` and supply `ranges` to `setPreparedPointPages`. Pass the
visible ranges in their logical input order. One compute sort covers all
ranges of the actor, including across page boundaries. Scene-wide
ordering across separate actors still follows the renderer's prop order.

```js
mapper.setPreparedPointPages({
  storage,
  ranges: Uint32Array.of(pageB, 0, countB, pageA, 0, countA),
  gpuSort: {
    maxScratchBytes: 64 * 1024 * 1024,
    onFallback: reportSortUnavailable,
  },
  order: latestCpuOrder,
});
```

The GPU sorts farthest first by squared distance from the eye. It uses
compensated Float32 arithmetic and a two-word key that includes 24 bits
from the distance residual. Equal keys retain the logical input order.
The GPU starts from the packed render centers. The CPU worker can use the
original geometry and Float64 transforms, and may distinguish additional
near-ties. Use the CPU worker when its exact order is required.

A parallel projection uses the distance from the eye as well, not the depth.
Overlapping splats away from the middle of the view can then blend in the
wrong order if the eye is close to them. A camera farther back along the view
direction draws the same picture and reduces the error.

Upload the pages on the view's current device before publishing them.
Republish `ranges` and `gpuSort` as new values when they change. Eye movement,
page writes and origin changes invalidate the output. Tuple writes
conservatively invalidate it for every attribute. View direction changes at a
fixed eye reuse the order. When the device is replaced, repopulate the pages
before they can draw again.

The optional CPU `order` supplies the draw while compute initializes or when
WebGPU limits, validation or allocation prevent a sort. The caller can
produce a new CPU order after `onFallback`; when no CPU order is available,
the mapper waits to draw. A workspace that failed validation or allocation
stays failed for the `gpuSort` object it was reported to. Publishing a new
`gpuSort` object starts a new workspace.

`maxScratchBytes` bounds one sort workspace for this mapper, including its
output, and defaults to 64 MiB. When the ranges outgrow the workspace, the
mapper allocates a larger one in the background. Meanwhile it keeps drawing
the previous order if every slot that order covers is still in the current
ranges, and otherwise draws the CPU `order` or nothing. The previous
workspace stays alive until the new one has produced an order, so while a
workspace grows the transient total can reach the sum of the two.
Caller-owned pages, other actors and resources retained by submitted work
have separate costs.

### Quantized keys

`keyBits: 16` or `keyBits: 24` sorts by that many bits of the eye distance
instead of the exact key: four or six radix passes over 8-byte items instead
of fourteen over 12-byte items. The keys cover the camera's view, from half
the near clipping distance to twice the distance of the far plane's corners.
That range is kept while it still covers the view and is at most 16 times
wider than needed, so clipping range changes alone do not re-sort. A host
that renders with an explicit projection matrix, whose clipping range does
not describe the view, sets `distanceRange: [nearest, farthest]` to the eye
distances the keys cover instead. Splats outside the covered distances share
its first or last key. Splats within one key step of each other keep their
logical input order.
`keyMapping: 'log'`, the default, gives every distance the same relative
precision; `'reciprocal'` is finer near the eye.

### Re-sort distance

By default any eye translation re-sorts. A positive `resortDistance` keeps
the last order until the eye has moved by that fraction of the distance from
the eye to the nearest splat center, as measured at that sort. Two splats'
distances change by at most twice the eye's movement, so with a small
fraction only nearly tied splats can be drawn out of order. Measuring the
nearest distance copies four bytes back to the CPU after each sort; with the
default 0 there is no readback. Until the first measurement arrives, every eye
translation re-sorts. A sort that starts while an earlier measurement is under
way is not measured itself. It uses the earlier distance, less the distance
the eye has moved since. A change to `ranges`, page allocation or contents,
page origins, the actor matrix, the camera's model transform, the quantization
range or the `gpuSort` object always re-sorts and discards the measured
distance.

### Diagnostics and prepared workspaces

The WebGPU view node's `getDepthSortResult()` exposes the last encoded eye,
instance count and borrowed output buffer for diagnostics.
The view node's `getDepthSortScratchBytes()` reports the bytes of the
mapper's live sort workspaces, both of them while one grows. Apart from the
optional nearest-distance readback, routine rendering binds the output
directly and performs no CPU readback.

A host that publishes `preparedSorter` creates it with `createDepthSorter`
from `depthSorter.js` and prepares it with the counts and `keyBits` it will
publish. A sorter holds one order, so prepare one per actor and renderer. When
several use the same sorter in a frame, only the first one gets it. The others
create a workspace of their own, bounded by the same `maxScratchBytes`, and
draw the CPU `order` or nothing until it is ready. To release a sorter,
publish another `gpuSort` first. The exported
`getDepthSortScratchBytes(device, count, rangeCount, pageCount, keyBits)` from
the same module returns the bytes such a workspace needs without allocating
anything, so the host can choose `maxScratchBytes` or check whether a set of
ranges fits before preparing. The mapper does not call it. A growing workspace
adds headroom beyond this size, as much as the budget allows.
