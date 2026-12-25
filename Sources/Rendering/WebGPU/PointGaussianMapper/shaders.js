const powerOpacitySupport = `
fn powerOpacityRadius(opacity: f32) -> f32 {
  let shape = sqrt(1.0 + 2.718281828459045 * log(max(1.0, opacity)));
  return 3.0 + 0.7 * (shape - 1.0);
}
`;

// The cutoff already accounts for actor and range opacity.
const cutoffShader = `
fn cutoffRadius(opacity: f32, cutoff: f32) -> f32 {
  var gaussian = cutoff / opacity;
  if (opacity > 1.0) {
    gaussian = 1.0 - pow(1.0 - cutoff, 1.0 / opacity);
  }
  return sqrt(max(-2.0 * log(max(gaussian, 1e-30)), 0.0));
}
`;

// KHR/SPZ basis order. Tuple RGB supplies the constant term.
const BASIS_COUNT = [
  '-0.4886025119029199 * y',
  '0.4886025119029199 * z',
  '-0.4886025119029199 * x',
  '1.092548430592079 * x * y',
  '-1.092548430592079 * y * z',
  '0.31539156525252 * (2.0 * z * z - x * x - y * y)',
  '-1.092548430592079 * x * z',
  '0.5462742152960395 * (x * x - y * y)',
  '-0.5900435899266435 * y * (3.0 * x * x - y * y)',
  '2.890611442640554 * x * y * z',
  '-0.4570457994644657 * y * (4.0 * z * z - x * x - y * y)',
  '0.3731763325901154 * z * (2.0 * z * z - 3.0 * x * x - 3.0 * y * y)',
  '-0.4570457994644657 * x * (4.0 * z * z - x * x - y * y)',
  '1.445305721320277 * z * (x * x - y * y)',
  '-0.5900435899266435 * x * (x * x - 3.0 * y * y)',
];
const WORDS_PER_SPLAT = [0, 3, 6, 12];

// Sign-extend each packed channel before applying the basis weights.
export function harmonicsDeclarations(shOrder) {
  const termCount = (shOrder + 1) ** 2 - 1;
  return `
const harmonicsWords = ${WORDS_PER_SPLAT[shOrder]}u;

fn harmonicCoefficient(base: u32, i: u32) -> f32 {
  let word = splatHarmonics[base + i / 4u];
  return f32(bitcast<i32>(word << (24u - 8u * (i % 4u))) >> 24u);
}

fn harmonicsColor(slot: u32, direction: vec3f) -> vec3f {
  let squaredLength = dot(direction, direction);
  var unitDirection = vec3f(0.0, 0.0, 1.0);
  if (squaredLength > 0.0) { unitDirection = direction * inverseSqrt(squaredLength); }
  let x = unitDirection.x;
  let y = unitDirection.y;
  let z = unitDirection.z;
  var basis = array<f32, ${termCount}>(
    ${BASIS_COUNT.slice(0, termCount).join(',\n    ')}
  );
  let base = slot * harmonicsWords;
  var rgb = vec3f(0.0);
  for (var i = 0u; i < ${termCount}u; i++) {
    rgb += basis[i] * vec3f(
      harmonicCoefficient(base, 3u * i),
      harmonicCoefficient(base, 3u * i + 1u),
      harmonicCoefficient(base, 3u * i + 2u)
    );
  }
  return rgb / 128.0;
}
`;
}

// Normalize in page space so nonuniform actor scale is accounted for.
export const harmonicsEvaluation = `  {
    let firstColumn = 1u + 3u * (index / splatUBO.PageTuples);
    let frame = mat3x3f(
      harmonicsFrames[firstColumn].xyz,
      harmonicsFrames[firstColumn + 1u].xyz,
      harmonicsFrames[firstColumn + 2u].xyz
    );
    let direction = frame * (scPosition - harmonicsFrames[0].xyz);
    output.color = vec4f(
      max(vec3f(0.0), output.color.rgb + harmonicsColor(index, direction)),
      output.color.a
    );
  }`;

export const vertexShader = `
//VTK::Renderer::Dec
//VTK::Mapper::Dec
//VTK::Splat::Dec
//VTK::IOStructs::Dec

${powerOpacitySupport}
${cutoffShader}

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
  // Point primitives draw one vertex per sprite without instancing.
  var index = select(input.instanceId, input.cornerId, pointPrimitive);
  if (splatUBO.UseOrder != 0u) { index = splatOrder[index]; }
  //VTK::Splat::Read
  // Prepared pages store page-local positions; each page's translation to
  // the stabilized center is computed in double precision on the CPU.
  var scPosition = (splatUBO.MCSC * vec4f(tuple.position.xyz, 1.0)).xyz;
  // The opacity of the page's ranges multiplies the alpha that is blended,
  // not the opacity that shapes a power opacity kernel.
  var pageOpacity = 1.0;
  if (splatUBO.PageTuples != 0u) {
    let page = pageOffsets[index / splatUBO.PageTuples];
    scPosition = scPosition + page.xyz;
    pageOpacity = page.w;
  }
  let modelToView = rendererUBO.SCVCMatrix * splatUBO.MCSC;
  let projection = rendererUBO.VCPCMatrix;
  let center = projection * rendererUBO.SCVCMatrix * vec4f(scPosition, 1.0);
  output.color = select(splatUBO.Color, tuple.color, splatUBO.UseColor != 0u);
  if (usePowerOpacity) {
    output.color.a = clamp(select(output.color.a, tuple.position.w, splatUBO.UseOpacity != 0u), 0.0, 1000.0);
  } else {
    output.color.a = select(output.color.a, clamp(tuple.position.w, 0.0, 1.0), splatUBO.UseOpacity != 0u) * splatUBO.Opacity * pageOpacity;
  }
  //VTK::Splat::PageOpacity
  output.offset = vec2f(0.0);

  // Clamp the power kernel peak before applying the actor and range opacities.

  let cutoff = splatUBO.AlphaCutoff;
  let alphaScale = select(1.0, splatUBO.Opacity * pageOpacity, usePowerOpacity);
  let peakAlpha = select(output.color.a, min(output.color.a, 1.0) * alphaScale, usePowerOpacity);
  let cutByAlpha = splatUBO.ScaleFactor != 0.0 && cutoff > 0.0 && peakAlpha < cutoff;
  if (!(center.w > 0.0) || center.z < 0.0 || center.z > center.w || cutByAlpha || pageOpacity <= 0.0) {
    output.Position = vec4f(0.0, 0.0, 2.0, 1.0);
    return output;
  }

  var corner = vec2f(f32(input.cornerId & 1u), f32(input.cornerId >> 1u)) * 2.0 - 1.0;
  if (pointPrimitive) { corner = vec2f(0.0); }
  var ndc = center.xy / center.w;
  if (snapPointToPixel) {
    // Snapping keeps all MSAA samples in one pixel.
    // Rounding at an exact boundary depends on the rasterizer.
    let origin = rendererUBO.imageOrigin;
    let size = max(rendererUBO.imageSize, vec2f(1.0));
    let pixel = origin + vec2f(0.5 + 0.5 * ndc.x, 0.5 - 0.5 * ndc.y) * size;
    let snapped = (floor(pixel) + vec2f(0.5) - origin) / size;
    ndc = vec2f(2.0 * snapped.x - 1.0, 1.0 - 2.0 * snapped.y);
  }
  var quadOffset: vec2f;
  if (splatUBO.ScaleFactor == 0.0) {
    // The point diameter in pixels.
    var pointSize = splatUBO.PointSize;
    //VTK::PointSize::Impl
    // A square of less than one rendered pixel can miss every pixel center.
    let viewport = max(rendererUBO.viewportSize, vec2f(1.0));
    let imageScale = max(rendererUBO.imageSize, vec2f(1.0)) / viewport;
    let renderScale = min(imageScale.x, imageScale.y);
    if (pointSize > 0.0) { pointSize = max(pointSize, 1.0 / renderScale); }
    //VTK::PointCoord::Impl
    quadOffset = corner * pointSize / viewport;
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
    let localJacobian = jacobian * linear;
    let lowpass = splatUBO.Lowpass.xyz;
    var bound = splatUBO.BoundScale;
    if (usePowerOpacity) {
      bound = powerOpacityRadius(output.color.a);
      if (cutoff > 0.0) {
        bound = min(bound, cutoffRadius(output.color.a, cutoff / alphaScale));
      }
    } else if (cutoff > 0.0) {
      // Past this radius, in standard deviations, alpha is below the cutoff.
      bound = min(bound, sqrt(2.0 * log(output.color.a / cutoff)));
    }
    let dilation = splatUBO.Dilation;

    let clearance = abs(ndc) - vec2f(1.0001);
    if (any(clearance > vec2f(0.0)) && all(lowpass == vec3f(0.0)) && dilation == 0.0) {
      // Rotation preserves length. Each projected standard deviation is
      // bounded by the largest local scale times the corresponding row norm.
      // A corner is at most sqrt(2) times that far from the center.
      let localX = vec3f(localJacobian[0].x, localJacobian[1].x, localJacobian[2].x);
      let localY = vec3f(localJacobian[0].y, localJacobian[1].y, localJacobian[2].y);
      let normsSquared = vec2f(dot(localX, localX), dot(localY, localY));
      let maxScale = max(max(abs(radius.x), abs(radius.y)), abs(radius.z));
      let maxRadius = bound * maxScale;
      // Allow for floating-point error in the rotated covariance factorization.
      let slack = 0.001 * (normsSquared.x + normsSquared.y);
      let extentSquared = (2.0 * maxRadius * maxRadius) * (normsSquared + vec2f(slack));
      let outsideX = clearance.x > 0.0 && clearance.x * clearance.x > extentSquared.x;
      let outsideY = clearance.y > 0.0 && clearance.y * clearance.y > extentSquared.y;
      if (outsideX || outsideY) {
        output.Position = vec4f(0.0, 0.0, 2.0, 1.0);
        return output;
      }
    }

    let rotation = quaternionMatrix(tuple.rotation);
    let basis = mat3x3f(rotation[0] * radius.x, rotation[1] * radius.y, rotation[2] * radius.z);
    let projected = localJacobian * basis;
    var cov = projected * transpose(projected) +
      mat2x2f(vec2f(lowpass.x, lowpass.y), vec2f(lowpass.y, lowpass.z));
    if (dilation > 0.0) {
      // A variance in square pixels, in normalized device units.
      let pixel = 2.0 / max(rendererUBO.viewportSize, vec2f(1.0));
      let original = determinant(cov);
      cov[0].x += dilation * pixel.x * pixel.x;
      cov[1].y += dilation * pixel.y * pixel.y;
      if (splatUBO.DilationCompensation != 0u && !usePowerOpacity) {
        // Keep the integrated opacity of the widened Gaussian.
        output.color.a *= sqrt(max(original, 0.0) / max(determinant(cov), 1e-30));
        if (cutoff > 0.0) {
          if (output.color.a < cutoff) {
            output.Position = vec4f(0.0, 0.0, 2.0, 1.0);
            return output;
          }
          bound = min(bound, sqrt(2.0 * log(output.color.a / cutoff)));
        }
      }
    }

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
    if (splatUBO.MinimumPixelRadius > 0.0) {
      let halfViewport = 0.5 * rendererUBO.viewportSize;
      let pixelRadius = bound * max(
        length(transform[0] * halfViewport),
        length(transform[1] * halfViewport)
      );
      if (pixelRadius < splatUBO.MinimumPixelRadius) {
        output.Position = vec4f(0.0, 0.0, 2.0, 1.0);
        return output;
      }
    }
    output.offset = bound * corner;
    quadOffset = transform * output.offset;
  }
  output.Position = vec4f(ndc + quadOffset, center.z / center.w, 1.0);
  return output;
}
`;

export const fragmentShader = `
//VTK::Mapper::Dec
//VTK::Splat::Dec
//VTK::RenderEncoder::Dec
//VTK::IOStructs::Dec

${powerOpacitySupport}

@fragment fn main(
//VTK::IOStructs::Input
)
//VTK::IOStructs::Output
{
  var output: fragmentOutput;
  //VTK::PointShape::Impl
  var computedColor = input.color;
  let radiusSquared = dot(input.offset, input.offset);
  if (usePowerOpacity) {
    let opacity = input.color.a;
    let support = powerOpacityRadius(opacity);
    if (radiusSquared > support * support) { discard; }
    let gaussian = exp(-0.5 * radiusSquared);
    var alpha = opacity * gaussian;
    if (opacity > 1.0) {
      alpha = 1.0 - pow(1.0 - gaussian, opacity);
    }
    computedColor.a = alpha * splatUBO.Opacity;
  } else {
    computedColor.a = computedColor.a * exp(-0.5 * radiusSquared);
  }
  //VTK::Splat::PageOpacity
  //VTK::Splat::Discard
  //VTK::RenderEncoder::Impl
  return output;
}
`;
