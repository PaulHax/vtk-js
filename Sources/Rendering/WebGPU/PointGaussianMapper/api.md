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
currently repack the tuple buffer. This backend has no custom GLSL,
OpenGL-prepared texture access, point-id picking or clipping-plane support.
