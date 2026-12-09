@group(1) @binding(0) var src : texture_2d<f32>;
@group(1) @binding(1) var smp : sampler;
@fragment fn fsDown(v: VOut) -> @location(0) vec4f {
  return textureSampleLevel(src, smp, v.uv, 0.0);
}
