// HDR conversion, bloom pyramid, tone mapping.
@group(1) @binding(0) var srcTex : texture_2d<f32>;
@group(1) @binding(1) var bloomTex : texture_2d<f32>;
@group(1) @binding(2) var smp : sampler;

// accumulation (rgba32f, tile-local) -> full HDR image
@fragment fn fsPrep(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let p = vec2i(fc.xy) - vec2i(U.res_tile.zw);
  return vec4f(min(textureLoad(srcTex, p, 0).rgb, vec3f(6e4)), 1.0);
}

// 13-tap downsample (Jimenez 2014)
@fragment fn fsBloomDown(v: VOut) -> @location(0) vec4f {
  let ts = 1.0 / vec2f(textureDimensions(srcTex));
  let uv = v.uv;
  var a = textureSampleLevel(srcTex, smp, uv + ts * vec2f(-2, -2), 0.0).rgb;
  var b = textureSampleLevel(srcTex, smp, uv + ts * vec2f(0, -2), 0.0).rgb;
  var c = textureSampleLevel(srcTex, smp, uv + ts * vec2f(2, -2), 0.0).rgb;
  var d = textureSampleLevel(srcTex, smp, uv + ts * vec2f(-2, 0), 0.0).rgb;
  var e = textureSampleLevel(srcTex, smp, uv, 0.0).rgb;
  var f = textureSampleLevel(srcTex, smp, uv + ts * vec2f(2, 0), 0.0).rgb;
  var g = textureSampleLevel(srcTex, smp, uv + ts * vec2f(-2, 2), 0.0).rgb;
  var h = textureSampleLevel(srcTex, smp, uv + ts * vec2f(0, 2), 0.0).rgb;
  var i = textureSampleLevel(srcTex, smp, uv + ts * vec2f(2, 2), 0.0).rgb;
  var j = textureSampleLevel(srcTex, smp, uv + ts * vec2f(-1, -1), 0.0).rgb;
  var k = textureSampleLevel(srcTex, smp, uv + ts * vec2f(1, -1), 0.0).rgb;
  var l = textureSampleLevel(srcTex, smp, uv + ts * vec2f(-1, 1), 0.0).rgb;
  var m = textureSampleLevel(srcTex, smp, uv + ts * vec2f(1, 1), 0.0).rgb;
  var o = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  return vec4f(min(o, vec3f(2e4)), 1.0);
}

// 3x3 tent upsample, additively blended onto the next larger level
@fragment fn fsBloomUp(v: VOut) -> @location(0) vec4f {
  let ts = 1.0 / vec2f(textureDimensions(srcTex));
  var s = vec3f(0.0);
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let w = f32((2 - abs(x)) * (2 - abs(y))) / 16.0;
      s += w * textureSampleLevel(srcTex, smp, v.uv + ts * vec2f(f32(x), f32(y)), 0.0).rgb;
    }
  }
  return vec4f(s * 0.85, 1.0);
}

fn agxContrast(x: vec3f) -> vec3f {
  let x2 = x * x; let x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
fn agx(c: vec3f) -> vec3f {
  let m = mat3x3f(0.842479062253094, 0.0423282422610123, 0.0423756549057051,
                  0.0784335999999992, 0.878468636469772, 0.0784336,
                  0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  let mi = mat3x3f(1.19687900512017, -0.0528968517574562, -0.0529716355144438,
                   -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
                   -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  let lo = -12.47393; let hi = 4.026069;
  var v = clamp(log2(max(m * c, vec3f(1e-10))), vec3f(lo), vec3f(hi));
  v = agxContrast((v - lo) / (hi - lo));
  // slight "golden" look: lift contrast, keep saturation restrained
  let l = dot(v, vec3f(0.2126, 0.7152, 0.0722));
  v = l + (v - l) * U.misc2.w;
  return clamp(mi * v, vec3f(0.0), vec3f(1.0));
}

@fragment fn fsFinal(v: VOut) -> @location(0) vec4f {
  let fc = v.pos;
  let dim = vec2f(textureDimensions(srcTex));
  let hdr = textureLoad(srcTex, vec2i(fc.xy), 0).rgb;
  let bl = textureSampleLevel(bloomTex, smp, v.uv, 0.0).rgb;
  var c = mix(hdr, bl, U.post.y) * exp2(U.post.x);
  // camera white balance: neutralise a blackbody of temperature WB (von Kries-style in linear RGB)
  let wr = planck(6500.0) / luma(planck(6500.0));
  let wt = planck(U.tile.z) / luma(planck(U.tile.z));
  c *= wr / max(wt, vec3f(1e-4));
  // vignette (optical falloff, cos^4-like)
  let q = (v.uv - 0.5) * vec2f(dim.x / dim.y, 1.0);
  c *= mix(1.0, pow(1.0 / (1.0 + dot(q, q) * 0.9), 2.0), U.post.w);
  var o = agx(c);
  // film grain + dither
  var r: Rng; r.s = pcg(u32(fc.x) * 7919u + pcg(u32(fc.y) * 104729u + u32(U.misc.z)));
  let gn = (rnd(&r) + rnd(&r) - 1.0);
  o += gn * U.post.z * 0.05 * sqrt(max(dot(o, vec3f(0.333)), 0.0)) + (rnd(&r) - 0.5) / 255.0;
  return vec4f(clamp(o, vec3f(0.0), vec3f(1.0)), 1.0);
}
