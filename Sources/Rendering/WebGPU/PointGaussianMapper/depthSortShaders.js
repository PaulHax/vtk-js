/* eslint-disable no-undef, no-bitwise */

// A global stable LSD radix sort over camera-relative distances. The gather
// walks compact draw ranges in caller order, so equal keys retain that order
// even when the ranges are in different workgroups or reversed in storage.
export const BLOCK_SIZE = 256;
export const RADIX = 16;
export const DIGITS = 8;
export const code = /* wgsl */ `
struct SplatTuple {
  position: vec4f,
  scale: vec4f,
  rotation: vec4f,
  color: vec4f,
};
struct SortParameters {
  // tuple count, block count, range count, tuples per page
  sizes: vec4u,
  rowX: vec4f,
  rowY: vec4f,
  rowZ: vec4f,
};
struct RadixParameters { shift: u32 };
@group(0) @binding(0) var<uniform> params: SortParameters;
@group(0) @binding(1) var<storage, read> tuples: array<SplatTuple>;
@group(0) @binding(2) var<storage, read> ranges: array<vec2u>;
@group(0) @binding(3) var<storage, read> translations: array<vec4f>;
@group(0) @binding(4) var<storage, read> source: array<vec2u>;
@group(0) @binding(5) var<storage, read_write> destination: array<vec2u>;
@group(0) @binding(6) var<storage, read_write> offsets: array<u32>;
@group(0) @binding(7) var<uniform> digit: RadixParameters;
@group(0) @binding(8) var<storage, read_write> order: array<u32>;

const BLOCK = ${BLOCK_SIZE}u;
const BINS = ${RADIX}u;
const WORDS = BLOCK / 32u;

fn transform(p: vec3f) -> vec3f {
  return vec3f(
    dot(p, params.rowX.xyz), dot(p, params.rowY.xyz), dot(p, params.rowZ.xyz)
  );
}

@compute @workgroup_size(${BLOCK_SIZE})
fn gather(@builtin(global_invocation_id) invocation: vec3u) {
  let index = invocation.x;
  if (index >= params.sizes.x) { return; }
  // Find the last range whose compact offset is <= index.
  var lo = 0u;
  var hi = params.sizes.z;
  while (lo + 1u < hi) {
    let mid = (lo + hi) / 2u;
    if (ranges[mid].x <= index) { lo = mid; } else { hi = mid; }
  }
  let range = ranges[lo];
  let slot = range.y + (index - range.x);
  let p = tuples[slot].position.xyz;
  let reference = tuples[ranges[0].y].position.xyz;
  let anchorToEye = vec3f(params.rowX.w, params.rowY.w, params.rowZ.w);
  let eyeToReference = anchorToEye + transform(reference);
  let delta = translations[slot / params.sizes.w].xyz + transform(p - reference);
  // |point - eye|^2 - |reference - eye|^2. Subtracting a common distance
  // before forming the key retains nearby separations when the eye is far.
  let distance = dot(delta, 2.0 * eyeToReference + delta);
  let bits = bitcast<u32>(distance + 0.0);
  // Flip the sign bit for positives and invert negatives to get ascending
  // float order, then invert again for farthest first.
  let ascending = select(bits ^ 0x80000000u, ~bits, bits >= 0x80000000u);
  let key = select(~ascending, 0xffffffffu, (bits & 0x7fffffffu) >= 0x7f800000u);
  destination[index] = vec2u(key, slot);
}

fn bucket(key: u32) -> u32 {
  return (key >> digit.shift) & (BINS - 1u);
}
fn address(bin: u32, block: u32) -> u32 {
  return bin * (params.sizes.y + 1u) + block;
}

var<workgroup> counts: array<atomic<u32>, ${RADIX}>;
@compute @workgroup_size(${BLOCK_SIZE})
fn histogram(@builtin(global_invocation_id) invocation: vec3u,
             @builtin(local_invocation_index) lane: u32,
             @builtin(workgroup_id) group: vec3u) {
  // Workgroup variables start at zero for every workgroup and dispatch.
  if (invocation.x < params.sizes.x) {
    atomicAdd(&counts[bucket(source[invocation.x].x)], 1u);
  }
  workgroupBarrier();
  if (lane < BINS) {
    offsets[address(lane, group.x)] = atomicLoad(&counts[lane]);
  }
}

var<workgroup> scan: array<u32, ${BLOCK_SIZE}>;
@compute @workgroup_size(${BLOCK_SIZE})
fn scanBlocks(@builtin(local_invocation_index) lane: u32,
              @builtin(workgroup_id) group: vec3u) {
  let bin = group.x;
  let blocks = params.sizes.y;
  let segment = (blocks + BLOCK - 1u) / BLOCK;
  let begin = lane * segment;
  let end = min(begin + segment, blocks);
  var sum = 0u;
  for (var block = begin; block < end; block++) {
    sum += offsets[address(bin, block)];
  }
  scan[lane] = sum;
  workgroupBarrier();
  // Exclusive Blelloch scan of segment sums.
  for (var stride = 1u; stride < BLOCK; stride *= 2u) {
    let right = (lane + 1u) * stride * 2u - 1u;
    if (right < BLOCK) { scan[right] += scan[right - stride]; }
    workgroupBarrier();
  }
  if (lane == 0u) {
    offsets[address(bin, blocks)] = scan[BLOCK - 1u];
    scan[BLOCK - 1u] = 0u;
  }
  workgroupBarrier();
  for (var stride = BLOCK / 2u; stride > 0u; stride /= 2u) {
    let right = (lane + 1u) * stride * 2u - 1u;
    if (right < BLOCK) {
      let left = scan[right - stride];
      scan[right - stride] = scan[right];
      scan[right] += left;
    }
    workgroupBarrier();
  }
  var prefix = scan[lane];
  for (var block = begin; block < end; block++) {
    let location = address(bin, block);
    let count = offsets[location];
    offsets[location] = prefix;
    prefix += count;
  }
}

var<workgroup> masks: array<atomic<u32>, ${RADIX * (BLOCK_SIZE / 32)}>;
var<workgroup> starts: array<u32, ${RADIX}>;
@compute @workgroup_size(${BLOCK_SIZE})
fn scatter(@builtin(global_invocation_id) invocation: vec3u,
           @builtin(local_invocation_index) lane: u32,
           @builtin(workgroup_id) group: vec3u) {
  let live = invocation.x < params.sizes.x;
  var item = vec2u(0u);
  var bin = 0u;
  let word = lane / 32u;
  let bit = 1u << (lane % 32u);
  if (live) {
    item = source[invocation.x];
    bin = bucket(item.x);
    atomicOr(&masks[bin * WORDS + word], bit);
  }
  if (lane < BINS) {
    var base = offsets[address(lane, group.x)];
    for (var preceding = 0u; preceding < lane; preceding++) {
      base += offsets[address(preceding, params.sizes.y)];
    }
    starts[lane] = base;
  }
  workgroupBarrier();
  if (live) {
    var rank = countOneBits(atomicLoad(&masks[bin * WORDS + word]) & (bit - 1u));
    for (var preceding = 0u; preceding < word; preceding++) {
      rank += countOneBits(atomicLoad(&masks[bin * WORDS + preceding]));
    }
    destination[starts[bin] + rank] = item;
  }
}

@compute @workgroup_size(${BLOCK_SIZE})
fn extract(@builtin(global_invocation_id) invocation: vec3u) {
  if (invocation.x < params.sizes.x) {
    order[invocation.x] = source[invocation.x].y;
  }
}
`;
