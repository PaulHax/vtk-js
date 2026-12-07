# WebGPU point Gaussian mapper

Import a Geometry or All rendering profile and use `vtkPointGaussianMapper`
with a `WebGPU` view. The native view renders one quad per Gaussian with
perspective or parallel projection, isotropic or quaternion-oriented scales,
scalar scale and opacity functions, mapped point colors or Float32 RGBA, the
low-pass covariance filter, and the actor transform and opacity. With
`scaleFactor` zero, the quads have the actor's point size in pixels.

With splatting enabled, `pointOrder` selects and sequences Uint32 point ids
without repacking the tuple buffer. Non-emissive splats participate in
WebGPU's weighted order-independent translucency and use the opaque depth
buffer. For caller-ordered source-over blending, install the [source-over pass](../SourceOverTranslucentPass/api.md).
Emissive opaque-pass splats accumulate additively after ordinary opaque draws
and do not write depth.

The native mapper uploads the input arrays into its own GPU buffers.
A changed order uploads only the point ids. Input tuple modifications
repack the tuple buffer. For streamed tiles, `setPreparedPointPages` draws
from caller-written [page storage](../GaussianPageStorage/api.md) instead,
with subrange writes, page ranges or a slot order, and per-page translations
that keep camera moves from rewriting tuples. This backend has no custom GLSL,
OpenGL-prepared texture access, point-id picking or clipping-plane support.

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

`alphaCutoff` discards splat fragments whose alpha is below it. Without
power opacity, each quad also shrinks to the radius where the Gaussian
falloff reaches the cutoff, never beyond `boundScale`, and a splat whose peak
alpha is below the cutoff draws nothing. 1 / 255 matches the precision of
8-bit output. The default 0 keeps `boundScale` for every splat.

`screenDilation` adds a variance, in square pixels, to each splat's projected
covariance, so splats smaller than a pixel are filtered instead of aliased;
0.3 is the usual value. With `screenDilationCompensation`, the default,
the splat's opacity is scaled by the ratio of its projected footprint area
before and after dilation, so the widened splat keeps its integrated opacity
instead of thickening. Compensation does not apply to power opacity, and a
compensated alpha below `alphaCutoff` skips the splat. A positive dilation
disables the offscreen footprint rejection described above. The default 0
adds nothing.

`minimumPixelRadius` skips splats whose drawn quad, after the bound and any
dilation, has a half extent along its major axis smaller than that many
pixels. Skipped splats still count as instances and are still sorted. The
default 0 skips none.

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

Upload the pages on the view's current device before publishing them.
Republish `ranges` and `gpuSort` as new values when they change. Eye movement,
page writes and origin changes invalidate the output. Tuple writes
conservatively invalidate it for every attribute. View direction changes at a
fixed eye reuse the order. When the device is replaced, repopulate the pages
before they can draw again.

The optional CPU `order` supplies the draw while compute initializes or when
WebGPU limits, validation or allocation prevent a sort. The caller can
produce a new CPU order after `onFallback`; when no CPU order is available,
the mapper waits to draw. The scratch budget counts live buffers for this
mapper, including the output, and defaults to 64 MiB. Caller-owned pages,
other actors and resources retained by submitted work have separate costs.

The WebGPU view node's `getDepthSortResult()` exposes the last encoded eye,
instance count and borrowed output buffer for diagnostics.
`getDepthSortScratchBytes()` reports the mapper's live sort allocation.
Routine rendering binds the output directly and performs no CPU readback.
