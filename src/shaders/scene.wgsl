// Main path-sample pass: one jittered sample per pixel, progressive accumulation.
@group(1) @binding(0) var prevAccum : texture_2d<f32>;
@group(1) @binding(1) var astroCol  : texture_2d<f32>;
@group(1) @binding(2) var astroDist : texture_2d<f32>;
@group(1) @binding(3) var reflCol   : texture_2d<f32>;

@fragment fn fsScene(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let pix = vec2i(fc.xy);
  let q = vec2f(pix) + 0.5 + U.jit.xy + U.res_tile.zw;
  var rng: Rng; rng.s = pcg(u32(q.x) * 1973u + pcg(u32(q.y) * 9277u + u32(U.misc.z) * 26699u));
  let c = camera();
  let d = camRay(c, q);
  let ac = textureLoad(astroCol, pix, 0);
  let ad = textureLoad(astroDist, pix, 0).r;

  var tW = 1e30;
  if (d.y < 0.0) { tW = c.pos.y / -d.y; }

  var col = vec3f(0.0);
  if (ac.a > 0.5 && ad < tW) {
    col = ac.rgb;
  } else if (d.y < 0.0) {
    let p = c.pos + d * tW;
    let foot = tW * U.misc.x / max(-d.y, 0.02);
    let s = waterSurface(p.xz, foot);
    let n = normalize(vec3f(-s.grad.x, 1.0, -s.grad.y));
    let alpha = clamp(sqrt(U.water.y * U.water.y + 2.0 * min(s.lostVar, 0.02)), 0.002, 0.6);
    var m = sampleGGX(n, alpha, &rng);
    if (dot(m, -d) <= 0.0) { m = n; }
    var R = reflect(d, m);
    if (R.y < 0.0005) { R = normalize(vec3f(R.x, max(abs(R.y), 0.0005), R.z)); }
    let F = fresnel(dot(-d, m));
    var L = traceSky(R);
    // planar reflection of the astronaut, displaced by the local surface slope
    let slope = m.xz / max(m.y, 0.2);
    let off = vec2f(slope.x, -slope.y) * U.water2.z * U.bh.w / tW;
    let tp = clamp(vec2i(vec2f(pix) + off), vec2i(0), vec2i(textureDimensions(reflCol)) - 1);
    let rc = textureLoad(reflCol, tp, 0);
    L = mix(L, rc.rgb, rc.a);
    col = F * L;
    // firefly clamp: reflected point stars through stochastic microfacets are high-variance
    let lum = dot(col, vec3f(0.2126, 0.7152, 0.0722));
    if (U.tile.w > 0.0 && lum > U.tile.w) { col *= U.tile.w / lum; }
  } else {
    col = traceSky(d);
  }
  if (any(col != col) || any(col > vec3f(1e6))) { col = vec3f(0.0); }
  let prev = textureLoad(prevAccum, pix, 0);
  return vec4f(mix(prev.rgb, col, U.jit.w), 1.0);
}
