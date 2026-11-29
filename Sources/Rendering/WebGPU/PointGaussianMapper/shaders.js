export const vertexShader = `
//VTK::Renderer::Dec
//VTK::Mapper::Dec
//VTK::Splat::Dec
//VTK::IOStructs::Dec

fn quaternionMatrix(raw: vec4f) -> mat3x3f {
  var q = vec4f(1.0, 0.0, 0.0, 0.0);
  let squaredLength = dot(raw, raw);
  if (squaredLength > 0.0) {
    q = raw * inverseSqrt(squaredLength);
  }
  let r = q.x;
  let x = q.y;
  let y = q.z;
  let z = q.w;
  return mat3x3f(
    vec3f(1.0 - 2.0 * (y*y + z*z), 2.0 * (x*y + r*z), 2.0 * (x*z - r*y)),
    vec3f(2.0 * (x*y - r*z), 1.0 - 2.0 * (x*x + z*z), 2.0 * (y*z + r*x)),
    vec3f(2.0 * (x*z + r*y), 2.0 * (y*z - r*x), 1.0 - 2.0 * (x*x + y*y))
  );
}

@vertex fn main(
//VTK::IOStructs::Input
)
//VTK::IOStructs::Output
{
  var output: vertexOutput;
  var index = input.instanceId;
  if (splatUBO.UseOrder != 0u) { index = splatOrder[index]; }
  let tuple = splatData[index];
  // Prepared pages store page-local positions; each page's translation to
  // the stabilized center is computed in double precision on the CPU.
  var scPosition = (splatUBO.MCSC * vec4f(tuple.position.xyz, 1.0)).xyz;
  if (splatUBO.PageTuples != 0u) {
    scPosition = scPosition + pageOffsets[index / splatUBO.PageTuples].xyz;
  }
  let modelToView = rendererUBO.SCVCMatrix * splatUBO.MCSC;
  let projection = rendererUBO.VCPCMatrix;
  let center = projection * rendererUBO.SCVCMatrix * vec4f(scPosition, 1.0);
  output.color = select(splatUBO.Color, tuple.color, splatUBO.UseColor != 0u);
  output.color.a = select(output.color.a, clamp(tuple.position.w, 0.0, 1.0), splatUBO.UseOpacity != 0u) * splatUBO.Opacity;
  output.offset = vec2f(0.0);

  if (!(center.w > 0.0) || center.z < 0.0 || center.z > center.w) {
    output.Position = vec4f(0.0, 0.0, 2.0, 1.0);
    return output;
  }

  let corner = vec2f(f32(input.cornerId & 1u), f32(input.cornerId >> 1u)) * 2.0 - 1.0;
  let ndc = center.xy / center.w;
  var quadOffset: vec2f;
  if (splatUBO.ScaleFactor == 0.0) {
    // The point diameter in pixels.
    var pointSize = splatUBO.PointSize;
    //VTK::PointSize::Impl
    quadOffset = corner * pointSize / max(rendererUBO.viewportSize, vec2f(1.0));
  } else {
    // Derivative of the perspective divide, including off-axis and explicit
    // projections. Clamp only the derivative well outside the viewport.
    let guarded = clamp(ndc, vec2f(-1.3), vec2f(1.3));
    let rowX = vec3f(projection[0].x, projection[1].x, projection[2].x);
    let rowY = vec3f(projection[0].y, projection[1].y, projection[2].y);
    let rowW = vec3f(projection[0].w, projection[1].w, projection[2].w);
    let dx = (rowX - guarded.x * rowW) / center.w;
    let dy = (rowY - guarded.y * rowW) / center.w;
    let jacobian = mat3x2f(vec2f(dx.x, dy.x), vec2f(dx.y, dy.y), vec2f(dx.z, dy.z));
    let linear = mat3x3f(modelToView[0].xyz, modelToView[1].xyz, modelToView[2].xyz);
    let radius = tuple.scale.xyz * splatUBO.ScaleFactor;
    let rotation = quaternionMatrix(tuple.rotation);
    let basis = mat3x3f(rotation[0] * radius.x, rotation[1] * radius.y, rotation[2] * radius.z);
    let projected = jacobian * linear * basis;
    let lowpass = splatUBO.Lowpass.xyz;
    let cov = projected * transpose(projected) +
      mat2x2f(vec2f(lowpass.x, lowpass.y), vec2f(lowpass.y, lowpass.z));

    // The square root maps standard deviations into the projected ellipse.
    let trace = cov[0].x + cov[1].y;
    var transform = mat2x2f(
      vec2f(sqrt(max(cov[0].x, 0.0)), 0.0),
      vec2f(0.0, sqrt(max(cov[1].y, 0.0)))
    );
    if (abs(cov[0].y) > 0.001 * max(trace, 0.0)) {
      let halfTrace = 0.5 * trace;
      let term = sqrt(max(halfTrace * halfTrace - determinant(cov), 0.0));
      let major = halfTrace + term;
      let minor = max(halfTrace - term, 0.0);
      let axis = normalize(vec2f(major - cov[1].y, cov[0].y));
      transform = mat2x2f(sqrt(max(major, 0.0)) * axis, sqrt(minor) * vec2f(-axis.y, axis.x));
    }
    output.offset = splatUBO.BoundScale * corner;
    quadOffset = transform * output.offset;
  }
  output.Position = vec4f(ndc + quadOffset, center.z / center.w, 1.0);
  return output;
}
`;

export const fragmentShader = `
//VTK::RenderEncoder::Dec
//VTK::IOStructs::Dec

@fragment fn main(
//VTK::IOStructs::Input
)
//VTK::IOStructs::Output
{
  var output: fragmentOutput;
  //VTK::PointShape::Impl
  var computedColor = input.color;
  computedColor.a = computedColor.a * exp(-0.5 * dot(input.offset, input.offset));
  if (computedColor.a <= 0.0) { discard; }
  //VTK::RenderEncoder::Impl
  return output;
}
`;
