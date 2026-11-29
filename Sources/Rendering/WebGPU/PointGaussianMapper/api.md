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
