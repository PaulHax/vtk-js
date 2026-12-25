/* eslint-disable no-undef, no-bitwise */

// A global stable LSD radix sort over camera-relative distances, DIGIT_BITS
// per pass. The gather walks compact draw ranges in caller order, so equal
// keys retain that order even when the ranges are in different workgroups or
// reversed in storage.
//
// Exact keys are 56 bits: the Float32 squared distance and 24 bits of its
// residual. Quantized keys are 16 or 24 bits of the log or reciprocal of the
// distance over a range supplied per sort, which cuts the item size as well
// as the pass count.
//
// Four-bit digits keep the per-block histogram table at 1/16 of the item
// count; with eight-bit digits and 256-item blocks the table is as large as
// the items and each pass costs about three times as much.
export const BLOCK_SIZE = 256;
export const DIGIT_BITS = 4;
export const RADIX = 1 << DIGIT_BITS;
const LOW_PASSES = 24 / DIGIT_BITS;
export const EXACT_PASSES = LOW_PASSES + 32 / DIGIT_BITS;
export const MAX_PASSES = EXACT_PASSES;

export const KeyMapping = { LOG: 0, RECIPROCAL: 1 };

export function passCount(keyBits) {
  return keyBits ? Math.ceil(keyBits / DIGIT_BITS) : EXACT_PASSES;
}

// Shift and key word (exact keys: 0 low, 1 high) of a pass.
export function passDigit(keyBits, pass) {
  const high = !keyBits && pass >= LOW_PASSES;
  return [(high ? pass - LOW_PASSES : pass) * DIGIT_BITS, high ? 1 : 0];
}

export function itemBytes(keyBits) {
  return keyBits ? 8 : 12;
}

export function code(quantized) {
  const item = quantized
    ? 'struct SortItem { key: u32, slot: u32 };'
    : 'struct SortItem { high: u32, low: u32, slot: u32 };';
  return /* wgsl */ `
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
  lowX: vec4f,
  lowY: vec4f,
  lowZ: vec4f,
  // Quantized keys: offset and scale of the mapped distance, largest key,
  // and the mapping (0 log, 1 reciprocal).
  quantization: vec4f,
};
struct Translation { hi: vec4f, lo: vec4f };
${item}
// Bit shift within the key, word (exact keys: 0 low, 1 high) and whether the
// pass writes the final draw order.
struct RadixParameters { shift: u32, word: u32, last: u32 };
@group(0) @binding(0) var<uniform> params: SortParameters;
@group(0) @binding(1) var<storage, read> tuples: array<SplatTuple>;
@group(0) @binding(2) var<storage, read> ranges: array<vec2u>;
@group(0) @binding(3) var<storage, read> translations: array<Translation>;
@group(0) @binding(4) var<storage, read> source: array<SortItem>;
@group(0) @binding(5) var<storage, read_write> destination: array<SortItem>;
@group(0) @binding(6) var<storage, read_write> offsets: array<u32>;
@group(0) @binding(7) var<uniform> digit: RadixParameters;
@group(0) @binding(8) var<storage, read_write> order: array<u32>;
@group(0) @binding(9) var<storage, read_write> nearest: atomic<u32>;

const BLOCK = ${BLOCK_SIZE}u;
const BINS = ${RADIX}u;
const WORDS = BLOCK / 32u;

// Keep a rounded component and its residual until the full distance is
// available. Rounded centers can still compare equal at the available precision.
fn twoSum(a: f32, b: f32) -> vec2f {
  let sum = a + b;
  let right = sum - a;
  let error = (a - (sum - right)) + (b - right);
  return vec2f(sum, error);
}

fn add(a: vec2f, b: vec2f) -> vec2f {
  let sum = twoSum(a.x, b.x);
  return twoSum(sum.x, (a.y + b.y) + sum.y);
}

// Split with a bit mask so the residual does not depend on WGSL fma being fused.
fn product(a: f32, b: f32) -> vec2f {
  let hiA = bitcast<f32>(bitcast<u32>(a) & 0xfffff000u);
  let hiB = bitcast<f32>(bitcast<u32>(b) & 0xfffff000u);
  let loA = a - hiA;
  let loB = b - hiB;
  let high = a * b;
  let low = (((hiA * hiB - high) + hiA * loB) + loA * hiB) + loA * loB;
  return vec2f(high, low);
}

fn component(p: vec3f, row: vec4f, low: vec4f, page: vec2f) -> vec2f {
  let linear = add(add(product(row.x, p.x), product(row.y, p.y)), product(row.z, p.z));
  let shift = add(vec2f(row.w, low.w), page);
  return add(add(linear, vec2f(dot(low.xyz, p), 0.0)), shift);
}

fn square(value: vec2f) -> vec2f {
  let base = product(value.x, value.x);
  return twoSum(base.x, base.y + 2.0 * value.x * value.y);
}

var<workgroup> groupNearest: atomic<u32>;
@compute @workgroup_size(${BLOCK_SIZE})
fn gather(@builtin(global_invocation_id) invocation: vec3u,
          @builtin(local_invocation_index) lane: u32) {
  let index = invocation.x;
  if (lane == 0u) { atomicStore(&groupNearest, 0x7f800000u); }
  workgroupBarrier();
  if (index < params.sizes.x) {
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
    let page = translations[slot / params.sizes.w];
    let x = component(p, params.rowX, params.lowX, vec2f(page.hi.x, page.lo.x));
    let y = component(p, params.rowY, params.lowY, vec2f(page.hi.y, page.lo.y));
    let z = component(p, params.rowZ, params.lowZ, vec2f(page.hi.z, page.lo.z));
    let distance = add(add(square(x), square(y)), square(z));
    let bits = bitcast<u32>(max(distance.x, 0.0));
    atomicMin(&groupNearest, bits);
${
  quantized
    ? `    // Farthest first: larger distances map to smaller keys.
    let q = params.quantization;
    var mapped: f32;
    if (q.w == 0.0) {
      mapped = 0.5 * log(max(distance.x, 1e-30));
    } else {
      mapped = -inverseSqrt(max(distance.x, 1e-30));
    }
    let key = clamp(round((mapped - q.x) * q.y), 0.0, q.z);
    destination[index] = SortItem(u32(q.z) - u32(key), slot);`
    : `    let exponent = (bits >> 23u) & 255u;
    if (exponent == 255u) {
      destination[index] = SortItem(0xffffffffu, 0xffffffu, slot);
    } else {
      // The high word is monotonic for nonnegative floats. Break ties with 24
      // bits from the residual in units of that word's ULP, without changing
      // the order of distinct high words. Tiny distances at the bottom of the
      // range keep stable ties.
      var suffix = 0u;
      if (exponent >= 24u) {
        let ulp = bitcast<f32>((exponent - 23u) << 23u);
        let fraction = clamp(0.5 - distance.y / ulp, 0.0, 1.0);
        suffix = u32(round(fraction * 16777215.0));
      }
      destination[index] = SortItem(~bits, suffix, slot);
    }`
}
  }
  workgroupBarrier();
  if (lane == 0u) { atomicMin(&nearest, atomicLoad(&groupNearest)); }
}

fn bucket(item: SortItem) -> u32 {
${
  quantized
    ? '  let key = item.key;'
    : '  let key = select(item.low, item.high, digit.word == 1u);'
}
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
    atomicAdd(&counts[bucket(source[invocation.x])], 1u);
  }
  workgroupBarrier();
  if (lane < BINS) {
    offsets[address(lane, group.x)] = atomicLoad(&counts[lane]);
  }
}

var<workgroup> scan: array<u32, ${BLOCK_SIZE}>;
// Exclusive Blelloch scan of scan[0..BLOCK) by all lanes of a workgroup.
fn scanWorkgroup(lane: u32) {
  for (var stride = 1u; stride < BLOCK; stride *= 2u) {
    let right = (lane + 1u) * stride * 2u - 1u;
    if (right < BLOCK) { scan[right] += scan[right - stride]; }
    workgroupBarrier();
  }
  if (lane == 0u) { scan[BLOCK - 1u] = 0u; }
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
}

// One workgroup per bin: block offsets within the bin and the bin total.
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
  scanWorkgroup(lane);
  if (lane == BLOCK - 1u) {
    offsets[address(bin, blocks)] = scan[lane] + sum;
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
@compute @workgroup_size(${BLOCK_SIZE})
fn scatter(@builtin(global_invocation_id) invocation: vec3u,
           @builtin(local_invocation_index) lane: u32,
           @builtin(workgroup_id) group: vec3u) {
  let live = invocation.x < params.sizes.x;
  var item: SortItem;
  var bin = 0u;
  let word = lane / 32u;
  let bit = 1u << (lane % 32u);
  if (live) {
    item = source[invocation.x];
    bin = bucket(item);
    atomicOr(&masks[bin * WORDS + word], bit);
  }
  if (lane < BINS) { scan[lane] = offsets[address(lane, params.sizes.y)]; }
  workgroupBarrier();
  // Each bin starts after the totals of all smaller bins.
  var start = offsets[address(bin, group.x)];
  for (var smaller = 0u; smaller < bin; smaller++) { start += scan[smaller]; }
  if (live) {
    var rank = countOneBits(atomicLoad(&masks[bin * WORDS + word]) & (bit - 1u));
    for (var preceding = 0u; preceding < word; preceding++) {
      rank += countOneBits(atomicLoad(&masks[bin * WORDS + preceding]));
    }
    if (digit.last != 0u) {
      order[start + rank] = item.slot;
    } else {
      destination[start + rank] = item;
    }
  }
}
`;
}
