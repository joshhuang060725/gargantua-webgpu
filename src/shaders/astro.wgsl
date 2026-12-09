// Astronaut raster pass (glTF mesh). instance 0 = real, instance 1 = mirrored in the water plane.
@group(1) @binding(0) var baseTex : texture_2d<f32>;
@group(1) @binding(1) var baseSmp : sampler;
@group(1) @binding(2) var irrTex  : texture_2d<f32>;
@group(1) @binding(3) var envTex  : texture_2d<f32>;
@group(1) @binding(4) var envSmp  : sampler;

struct AV {
  @builtin(position) pos: vec4f,
  @location(0) wp: vec3f,     // un-mirrored world position
  @location(1) n: vec3f,      // un-mirrored normal
  @location(2) uv: vec2f,
  @location(3) @interpolate(flat) mir: f32,
};

const MODEL_H = 2.0108;

fn rotX(v: vec3f, piv: vec3f, th: f32) -> vec3f {
  let d = v - piv; let c = cos(th); let s = sin(th);
  return piv + vec3f(d.x, d.y * c - d.z * s, d.y * s + d.z * c);
}
fn rotXn(n: vec3f, th: f32) -> vec3f {
  let c = cos(th); let s = sin(th);
  return vec3f(n.x, n.y * c - n.z * s, n.y * s + n.z * c);
}

// Procedural walk cycle in model space (model height 2.01, +z = facing direction).
// Legs pivot at the hips with knee flexion during swing; arms swing opposite the legs.
fn walkPose(p: vec3f, n: vec3f) -> array<vec3f, 2> {
  let A = U.anim2.w;
  if (A <= 0.0) { return array<vec3f, 2>(p, n); }
  let ph = U.anim.y;
  let ax = abs(p.x);
  let left = smoothstep(-0.05, 0.05, p.x);
  let legW = (1.0 - smoothstep(0.74, 0.92, p.y)) * (1.0 - smoothstep(0.30, 0.36, ax));
  let kneeW = 1.0 - smoothstep(0.38, 0.52, p.y);
  let armW = smoothstep(0.29, 0.36, ax) * (1.0 - smoothstep(1.28, 1.42, p.y)) * smoothstep(0.62, 0.72, p.y);
  var q = p; var m = n;
  for (var sd = 0; sd < 2; sd++) {
    let sgn = select(-1.0, 1.0, sd == 0);           // +1 left (x>0), -1 right
    let wSide = select(1.0 - left, left, sd == 0);
    let sw = sgn * A * sin(ph);                       // hip swing (+ = forward)
    let kn = 1.25 * A * pow(0.5 + 0.5 * cos(ph * 1.0 - 0.35 + select(PI, 0.0, sd == 0)), 2.0);
    let hip = vec3f(sgn * 0.13, 0.86, 0.08);
    let knee = vec3f(sgn * 0.13, 0.46, 0.08);
    // knee first (lower leg folds back), then the whole leg about the hip
    var lp = rotX(p, knee, kn * kneeW);
    var ln = rotXn(n, kn * kneeW);
    lp = rotX(lp, hip, -sw); ln = rotXn(ln, -sw);
    q += (lp - p) * legW * wSide;
    m += (ln - n) * legW * wSide;
    // arm swings opposite to the leg on the same side
    let sh = vec3f(sgn * 0.33, 1.34, 0.05);
    let ab = 0.7 * sw;
    let wa = armW * select(1.0 - smoothstep(-0.3, -0.25, p.x), smoothstep(0.25, 0.3, p.x), sd == 0);
    q += (rotX(p, sh, ab) - p) * wa;
    m += (rotXn(n, ab) - n) * wa;
  }
  // body bob, lateral weight shift, slight forward lean
  q.y += 0.022 * cos(2.0 * ph);
  q.x += 0.018 * sin(ph);
  q = rotX(q, vec3f(0.0), 0.05);
  m = rotXn(m, 0.05);
  return array<vec3f, 2>(q, normalize(m));
}

@vertex fn vsAstro(@location(0) p0: vec3f, @location(1) n0: vec3f, @location(2) uv: vec2f,
                   @builtin(instance_index) inst: u32) -> AV {
  let pose = walkPose(p0, n0);
  let p = pose[0]; let n = pose[1];
  let s = U.astro.z / MODEL_H;
  let cy = cos(U.astro.w); let sy = sin(U.astro.w);
  let rp = vec3f(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy) * s;
  let rn = vec3f(n.x * cy + n.z * sy, n.y, -n.x * sy + n.z * cy);
  let ap = astroPos();
  let w = rp + vec3f(ap.x, -U.anim3.y, ap.y);
  let mir = f32(inst);
  var wv = w;
  if (inst == 1u) { wv.y = -w.y; }
  let c = camera();
  let e = wv - c.pos;
  let cc = vec3f(dot(e, c.right), dot(e, c.up), dot(e, c.fwd));
  let W = U.res_tile.x; let H = U.res_tile.y;
  let f = U.bh.w;
  let ts = U.tile.xy;
  let near = 0.05; let far = 5000.0;
  var o: AV;
  o.pos = vec4f(
    (2.0 * f / ts.x) * cc.x + (2.0 * (0.5 * W - U.res_tile.z - U.jit.x) / ts.x - 1.0) * cc.z,
    (2.0 * f / ts.y) * cc.y + (1.0 - 2.0 * (0.5 * H - U.res_tile.w - U.jit.y) / ts.y) * cc.z,
    cc.z * far / (far - near) - near * far / (far - near),
    cc.z);
  o.wp = w; o.n = rn; o.uv = uv; o.mir = mir;
  return o;
}

struct AOut { @location(0) col: vec4f, @location(1) dist: vec4f };

@fragment fn fsAstro(v: AV) -> AOut {
  let c = camera();
  var eye = c.pos;
  if (v.mir > 0.5) { eye.y = -eye.y; }
  var n = normalize(v.n);
  let V = normalize(eye - v.wp);
  if (dot(n, V) < 0.0) { n = -n; }
  let albedo = textureSample(baseTex, baseSmp, vec2f(v.uv.x, -v.uv.y)).rgb * 0.5 * U.misc2.x;
  let irr = textureSampleLevel(irrTex, envSmp, equirectUV(n), 0.0).rgb;
  let R = reflect(-V, n);
  let spec = textureSampleLevel(envTex, envSmp, equirectUV(R), 3.5).rgb;
  let Fs = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  // crude occlusion: lower body and inner folds see less of the sky
  let ao = mix(0.55, 1.0, smoothstep(0.0, 0.9, (v.wp.y + U.anim3.y) / U.astro.z));
  var col = (albedo * irr * (1.0 - Fs) + spec * Fs * 0.6) * ao * U.misc2.y;
  var o: AOut;
  o.col = vec4f(col, 1.0);
  o.dist = vec4f(length(v.wp - c.pos), 0.0, 0.0, 0.0);
  return o;
}
