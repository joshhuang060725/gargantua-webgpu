// Cosine-convolved irradiance / π from a low mip of the environment.
@group(1) @binding(0) var envLow : texture_2d<f32>;
@fragment fn fsIrr(v: VOut) -> @location(0) vec4f {
  let n = equirectDir(v.uv);
  let dim = vec2i(textureDimensions(envLow));
  var e = vec3f(0.0);
  for (var y = 0; y < dim.y; y++) {
    let th = (f32(y) + 0.5) / f32(dim.y) * PI;
    let dw = (TAU / f32(dim.x)) * (PI / f32(dim.y)) * sin(th);
    for (var x = 0; x < dim.x; x++) {
      let d = equirectDir(vec2f((f32(x) + 0.5) / f32(dim.x), (f32(y) + 0.5) / f32(dim.y)));
      e += textureLoad(envLow, vec2i(x, y), 0).rgb * max(dot(n, d), 0.0) * dw;
    }
  }
  return vec4f(e / PI, 1.0);
}
