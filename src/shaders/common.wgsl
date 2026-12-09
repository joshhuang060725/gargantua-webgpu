// ============================================================================
// Gargantua — shared WGSL: parameters, RNG, noise, blackbody, camera,
// Schwarzschild null-geodesic tracer, accretion disk, starfield, water.
// Units: black hole M = 1 (G = c = 1). Local scene (water, astronaut) in metres.
// ============================================================================

struct Params {
  res_tile : vec4f,  // full image W, H, tile offset x, y
  jit      : vec4f,  // jitter x, y (px), bh time (M), accumulation blend
  bh       : vec4f,  // r_cam, observer elevation above disk plane (rad), horizon tilt (rad), focal (px)
  cam      : vec4f,  // eye height (m), pitch (rad), yaw (rad), integrator step k
  disk     : vec4f,  // r_in, r_out, T_peak (K), brightness
  disk2    : vec4f,  // opacity, doppler mix, turbulence, rotation sense (+1/-1)
  stars    : vec4f,  // density, brightness, galaxy, seed
  water    : vec4f,  // wave amp, roughness, ripple amp (m), ripple wavenumber (rad/m)
  water2   : vec4f,  // ripple speed (m/s), ripple decay (1/m), reflection distortion, astronaut on
  astro    : vec4f,  // x, z (m), height (m), yaw (rad)
  post     : vec4f,  // exposure (EV), bloom, grain, vignette
  misc     : vec4f,  // pixel angle (rad), max steps, frame index, water time (s)
  misc2    : vec4f,  // suit albedo, env light gain, flow period (M), saturation
  tile     : vec4f,  // render-target (tile) width, height, white balance (K), unused
  anim     : vec4f,  // camera z travel (m), walk phase (rad), sky rotation (rad), loop mode
  anim2    : vec4f,  // loop period (s), travel per loop (m), sky symmetry k, walk swing (rad)
  anim3    : vec4f,  // walk speed (m/s), wading depth (m), wake emission interval (s), unused
};

fn astroPos() -> vec2f { return vec2f(U.astro.x, U.astro.y + U.anim.x); }

@group(0) @binding(0) var<uniform> U : Params;
@group(0) @binding(1) var<storage, read> BB : array<vec4f>;   // blackbody LUT (linear Rec.709, Y(6500K)=1)

const PI = 3.14159265358979;
const TAU = 6.28318530717959;

// ---------------------------------------------------------------- RNG / hash
fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn u01(h: u32) -> f32 { return f32(h >> 8u) * (1.0 / 16777216.0); }

struct Rng { s: u32 };
fn rnd(r: ptr<function, Rng>) -> f32 { (*r).s = pcg((*r).s); return u01((*r).s); }

fn hash3i(p: vec3i, seed: u32) -> u32 {
  return pcg(bitcast<u32>(p.x) ^ pcg(bitcast<u32>(p.y) ^ pcg(bitcast<u32>(p.z) ^ seed)));
}

// ---------------------------------------------------------------- value noise
fn vnoise(p: vec3f, seed: u32) -> f32 {
  let i = vec3i(floor(p));
  let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let a = u01(hash3i(i, seed));
  let b = u01(hash3i(i + vec3i(1, 0, 0), seed));
  let c = u01(hash3i(i + vec3i(0, 1, 0), seed));
  let d = u01(hash3i(i + vec3i(1, 1, 0), seed));
  let e = u01(hash3i(i + vec3i(0, 0, 1), seed));
  let g = u01(hash3i(i + vec3i(1, 0, 1), seed));
  let h = u01(hash3i(i + vec3i(0, 1, 1), seed));
  let k = u01(hash3i(i + vec3i(1, 1, 1), seed));
  return mix(mix(mix(a, b, u.x), mix(c, d, u.x), u.y), mix(mix(e, g, u.x), mix(h, k, u.x), u.y), u.z);
}

fn fbm(p0: vec3f, oct: i32, seed: u32) -> f32 {
  var p = p0; var a = 0.5; var s = 0.0; var n = 0.0;
  for (var i = 0; i < oct; i++) {
    s += a * vnoise(p, seed + u32(i) * 1013u);
    n += a; a *= 0.5; p = p * 2.03 + vec3f(1.7, 9.2, 3.1);
  }
  return s / n;
}

// ---------------------------------------------------------------- blackbody
const BB_N = 512.0;
const BB_LOG_MIN = 8.2288186904958;   // log2(300)
const BB_LOG_MAX = 15.8727840328276;  // log2(60000)
fn planck(T: f32) -> vec3f {
  let x = clamp((log2(max(T, 1.0)) - BB_LOG_MIN) / (BB_LOG_MAX - BB_LOG_MIN), 0.0, 1.0) * (BB_N - 1.0);
  let i = u32(floor(x));
  let j = min(i + 1u, u32(BB_N) - 1u);
  return max(mix(BB[i].rgb, BB[j].rgb, fract(x)), vec3f(0.0));
}
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

// ---------------------------------------------------------------- camera
struct Cam { pos: vec3f, fwd: vec3f, right: vec3f, up: vec3f };
fn camera() -> Cam {
  let p = U.cam.y; let y = U.cam.z;
  var c: Cam;
  c.pos = vec3f(0.0, U.cam.x, U.anim.x);
  c.fwd = vec3f(sin(y) * cos(p), sin(p), cos(y) * cos(p));
  c.right = vec3f(cos(y), 0.0, -sin(y));
  c.up = cross(c.fwd, c.right);
  return c;
}
// full-image pixel coordinate (y down) -> local world direction
fn camRay(c: Cam, q: vec2f) -> vec3f {
  let f = U.bh.w;
  let s = vec2f(q.x - 0.5 * U.res_tile.x, 0.5 * U.res_tile.y - q.y) / f;
  return normalize(c.right * s.x + c.up * s.y + c.fwd);
}

// local scene direction -> black-hole frame direction (y = spin / disk axis)
fn localToBH(d: vec3f) -> vec3f {
  let c = cos(U.bh.z); let s = sin(U.bh.z);
  let t = vec3f(d.x, d.y * c - d.z * s, d.y * s + d.z * c);
  return vec3f(t.x, t.y, -t.z);
}
fn observerPos() -> vec3f {
  return U.bh.x * vec3f(0.0, sin(U.bh.y), cos(U.bh.y));
}

// ---------------------------------------------------------------- starfield
fn cubeFace(d: vec3f) -> vec3f {  // returns (u, v, face)
  let a = abs(d);
  if (a.x >= a.y && a.x >= a.z) { return vec3f(d.z / a.x, d.y / a.x, select(1.0, 0.0, d.x > 0.0)); }
  if (a.y >= a.z) { return vec3f(d.x / a.y, d.z / a.y, select(3.0, 2.0, d.y > 0.0)); }
  return vec3f(d.x / a.z, d.y / a.z, select(5.0, 4.0, d.z > 0.0));
}
fn faceDir(uv: vec2f, f: f32) -> vec3f {
  if (f < 0.5) { return normalize(vec3f(1.0, uv.y, uv.x)); }
  if (f < 1.5) { return normalize(vec3f(-1.0, uv.y, uv.x)); }
  if (f < 2.5) { return normalize(vec3f(uv.x, 1.0, uv.y)); }
  if (f < 3.5) { return normalize(vec3f(uv.x, -1.0, uv.y)); }
  if (f < 4.5) { return normalize(vec3f(uv.x, uv.y, 1.0)); }
  return normalize(vec3f(uv.x, uv.y, -1.0));
}

fn starCell(d: vec3f, cell: vec2f, face: f32, n: f32, prob: f32, fluxScale: f32, seed: u32) -> vec3f {
  if (any(cell < vec2f(0.0)) || any(cell > vec2f(n - 1.0))) { return vec3f(0.0); }
  var r: Rng; r.s = hash3i(vec3i(vec2i(cell), i32(face)), seed);
  if (rnd(&r) > prob) { return vec3f(0.0); }
  let sp = (cell + vec2f(rnd(&r), rnd(&r))) / n * 2.0 - 1.0;
  let sd = faceDir(sp, face);
  let cr = cross(d, sd);
  let a2 = dot(cr, cr);
  let sig = max(U.misc.x * 0.6, 1e-6);
  if (a2 > 25.0 * sig * sig || dot(d, sd) < 0.0) { return vec3f(0.0); }
  // power-law flux distribution, blackbody colour 2800–14000 K
  let flux = fluxScale * min(pow(max(rnd(&r), 1e-4), -1.6), 300.0);
  let T = mix(2800.0, 14000.0, pow(rnd(&r), 2.2));
  let c = planck(T);
  return c / max(luma(c), 1e-6) * flux * exp(-a2 / (2.0 * sig * sig)) / (TAU * sig * sig);
}

// stars anywhere inside their cell; evaluate the 2x2 nearest cells so none are clipped
fn starLayer(d: vec3f, n: f32, prob: f32, fluxScale: f32, layer: u32) -> vec3f {
  let fc = cubeFace(d);
  let cf = (fc.xy * 0.5 + 0.5) * n;
  let base = floor(cf - 0.5);
  let seed = u32(U.stars.w) * 7919u + layer * 104729u;
  var c = vec3f(0.0);
  for (var j = 0; j < 2; j++) {
    for (var i = 0; i < 2; i++) {
      c += starCell(d, base + vec2f(f32(i), f32(j)), fc.z, n, prob, fluxScale, seed);
    }
  }
  return c;
}

fn galaxy(d: vec3f) -> vec3f {
  // galactic plane tilted relative to the disk
  let ca = cos(1.05); let sa = sin(1.05); let cb = cos(0.4); let sb = sin(0.4);
  var g = vec3f(d.x, d.y * ca - d.z * sa, d.y * sa + d.z * ca);
  g = vec3f(g.x * cb - g.y * sb, g.x * sb + g.y * cb, g.z);
  let lat = asin(clamp(g.y, -1.0, 1.0));
  let band = exp(-lat * lat / (2.0 * 0.13 * 0.13));
  let seed = u32(U.stars.w) + 77u;
  let n = fbm(g * 4.0, 5, seed);
  let dust = smoothstep(0.42, 0.68, fbm(g * 9.0 + 3.0, 5, seed + 9u));
  let core = exp(-dot(g.xz - vec2f(0.0, 1.0), g.xz - vec2f(0.0, 1.0)) * 1.5);
  let v = band * (0.25 + 0.75 * n * n) * (1.0 - 0.75 * dust * band) * (1.0 + 2.0 * core);
  return vec3f(1.0, 0.9, 0.78) * v * U.stars.z * 0.004 + vec3f(0.6, 0.7, 1.0) * 0.00004 * U.stars.z;
}

fn starfieldRaw(d: vec3f) -> vec3f {
  let den = U.stars.x; let br = U.stars.y * 1.2e-8;
  var c = starLayer(d, 40.0, 0.25 * den, br * 8.0, 0u);
  c += starLayer(d, 140.0, 0.35 * den, br * 1.5, 1u);
  c += starLayer(d, 420.0, 0.45 * den, br * 0.3, 2u);
  return c + galaxy(d);
}

fn rotY(d: vec3f, a: f32) -> vec3f {
  let c = cos(a); let s = sin(a);
  return vec3f(c * d.x - s * d.z, d.y, s * d.x + c * d.z);
}

// Distant sky rotated about the disk axis. With symmetry k > 1 the sky is made k-periodic
// in azimuth (seam cross-faded), so a rotation of 2π/k returns it exactly to its start.
fn starfield(d0: vec3f) -> vec3f {
  let d = rotY(d0, U.anim.z);
  let k = U.anim2.z;
  if (k < 1.5) { return starfieldRaw(d); }
  let S = TAU / k;
  let phi = atan2(d.z, d.x);
  let f = phi - S * floor(phi / S);
  let a = rotY(d, f - phi);
  let w = smoothstep(S * 0.8, S, f);
  var col = starfieldRaw(a) * (1.0 - w);
  if (w > 0.0) { col += starfieldRaw(rotY(a, -S)) * w; }
  return col;
}

// ---------------------------------------------------------------- accretion disk
fn diskTexture(r: f32, phi: f32, omega: f32, phase: f32, cyc: f32) -> vec2f {
  let a = phi - omega * phase;
  let seed = u32(U.stars.w) * 31u + u32(cyc) * 977u;
  let lr = log(r);
  let q = vec3f(cos(a) * 2.6, sin(a) * 2.6, lr * 7.0);
  let n = fbm(q, 5, seed);
  // thin filaments: strongly stretched along the orbit
  let q2 = vec3f(cos(a) * 1.4, sin(a) * 1.4, lr * 38.0);
  let fil = 1.0 - abs(2.0 * fbm(q2, 4, seed + 5u) - 1.0);
  return vec2f(n, fil);
}

struct DiskHit { em: vec3f, a: f32 };
fn shadeDisk(p: vec3f, Ly: f32) -> DiskHit {
  var o: DiskHit; o.em = vec3f(0.0); o.a = 0.0;
  let r = length(p.xz);
  let rin = U.disk.x; let rout = U.disk.y;
  if (r < rin || r > rout) { return o; }
  let dir = U.disk2.w;
  let omega = dir * pow(r, -1.5);
  // redshift: emitter on circular Keplerian orbit, static observer at r_cam
  let g = sqrt(max(1.0 - 3.0 / r, 1e-4)) / max(1.0 - omega * Ly, 1e-3) / sqrt(1.0 - 2.0 / U.bh.x);
  let geff = mix(1.0, g, U.disk2.y);
  // Novikov–Thorne-like temperature profile (zero-torque inner edge)
  let rm = rin * 49.0 / 36.0;
  let fmax = pow(rm, -3.0) * (1.0 - sqrt(rin / rm));
  let prof = pow(max(pow(r, -3.0) * (1.0 - sqrt(rin / r)) / fmax, 0.0), 0.25);
  // two cross-faded phases so differential rotation never shears to infinity
  let Tp = U.misc2.z;
  let t = U.jit.z;
  let ph1 = t - Tp * floor(t / Tp);
  let ph2 = (t + 0.5 * Tp) - Tp * floor((t + 0.5 * Tp) / Tp);
  let w1 = 1.0 - abs(2.0 * ph1 / Tp - 1.0);
  let phi = atan2(p.z, p.x);
  let lp = U.anim.w > 0.5;
  let n1 = diskTexture(r, phi, omega, ph1, select(floor(t / Tp), 0.0, lp));
  let n2 = diskTexture(r, phi, omega, ph2, select(floor((t + 0.5 * Tp) / Tp) + 0.5, 1.0, lp));
  let nn = mix(n2, n1, w1);
  let turb = U.disk2.z;
  let dens = mix(1.0, clamp(0.25 + 1.5 * nn.x * nn.x + 0.9 * nn.y * nn.y * nn.y, 0.0, 3.0), turb);
  let fade = smoothstep(rin, rin * 1.12, r) * (1.0 - smoothstep(mix(rin, rout, 0.45), rout, r));
  let T = U.disk.z * prof * (1.0 + turb * 0.35 * (nn.x - 0.5)) * geff;
  o.a = clamp(U.disk2.x * dens * fade, 0.0, 1.0);
  o.em = planck(T) * U.disk.w * (0.55 + 0.45 * dens);
  return o;
}

// ---------------------------------------------------------------- geodesic tracer
fn geoAccel(x: vec3f, h2: f32) -> vec3f {
  let r2 = dot(x, x);
  return x * (-3.0 * h2 / (r2 * r2 * sqrt(r2)));
}

// Trace a backward light ray leaving the observer in local direction dLocal.
fn traceSky(dLocal: vec3f) -> vec3f {
  let d = localToBH(dLocal);
  var x = observerPos();
  let r0 = length(x);
  let rh = x / r0;
  let dr = dot(d, rh);
  var v = normalize(rh * dr * sqrt(1.0 - 2.0 / r0) + (d - rh * dr));   // static-observer tetrad
  let hv = cross(x, v);
  let h2 = max(dot(hv, hv), 1e-12);
  let hn = hv / sqrt(h2);
  // physical impact parameter from the Binet first integral
  let u = 1.0 / r0;
  let up = -u * dot(x, v) / r0 / max(sqrt(h2) / r0, 1e-6);
  let b = 1.0 / sqrt(max(up * up + u * u * (1.0 - 2.0 * u), 1e-12));
  let Ly = -b * hn.y;   // photon angular momentum about the disk axis (forward time)

  let rEsc = max(3.0 * r0, 160.0);
  let k = U.cam.w;
  let maxSteps = i32(U.misc.y);
  var col = vec3f(0.0);
  var trans = 1.0;
  for (var i = 0; i < maxSteps; i++) {
    let r = length(x);
    if (r < 2.002) { return col; }
    if (r > rEsc && dot(x, v) > 0.0) { return col + trans * starfield(normalize(v)); }
    let dt = k * max(r - 1.5, 0.15) * clamp(r / 10.0, 1.0, 4.0);
    let a1 = geoAccel(x, h2);
    let x2 = x + v * (0.5 * dt); let v2 = v + a1 * (0.5 * dt);
    let a2 = geoAccel(x2, h2);
    let x3 = x + v2 * (0.5 * dt); let v3 = v + a2 * (0.5 * dt);
    let a3 = geoAccel(x3, h2);
    let x4 = x + v3 * dt; let v4 = v + a3 * dt;
    let a4 = geoAccel(x4, h2);
    let xn = x + (v + 2.0 * (v2 + v3) + v4) * (dt / 6.0);
    let vn = v + (a1 + 2.0 * (a2 + a3) + a4) * (dt / 6.0);
    if (x.y * xn.y < 0.0) {
      let hit = mix(x, xn, x.y / (x.y - xn.y));
      let dh = shadeDisk(hit, Ly);
      col += trans * dh.a * dh.em;
      trans *= 1.0 - dh.a;
      if (trans < 0.002) { return col; }
    }
    x = xn; v = vn;
  }
  return col;   // exhausted near the photon sphere: treat as captured
}

// ---------------------------------------------------------------- water
struct Surf { grad: vec2f, lostVar: f32 };

fn waterSurface(p: vec2f, foot: f32) -> Surf {
  var s: Surf; s.grad = vec2f(0.0); s.lostVar = 0.0;
  let t = U.misc.w;
  let amp = U.water.x;
  let loopT = U.anim2.x; let D = U.anim2.y;
  let lp = U.anim.w > 0.5;
  for (var i = 0; i < 14; i++) {
    let fi = f32(i);
    let lambda = 14.0 * pow(0.66, fi);
    var r: Rng; r.s = pcg(u32(i) * 9781u + 17u);
    let ang = 0.5 + (rnd(&r) - 0.5) * 2.2;
    let dir = vec2f(cos(ang), sin(ang));
    let A = amp * 0.011 * lambda;
    var w = sqrt(9.81 * TAU / lambda);
    var kv = dir * (TAU / lambda);
    if (lp) {
      // snap frequency and the along-track wavenumber so the field repeats after one loop
      w = TAU * max(1.0, round(w * loopT / TAU)) / loopT;
      let kk = w * w / 9.81;
      var kz = kk * dir.y;
      if (D > 0.0) { kz = TAU * round(kz * D / TAU) / D; }
      kv = vec2f(select(-1.0, 1.0, dir.x >= 0.0) * sqrt(max(kk * kk - kz * kz, 0.0)), kz);
    }
    let kk = length(kv);
    let ph = dot(kv, p) - w * t + rnd(&r) * TAU;
    let fade = 1.0 - smoothstep(0.15, 0.6, foot * kk / TAU);
    s.grad += fade * A * cos(ph) * kv;
    s.lostVar += (1.0 - fade * fade) * 0.5 * (A * kk) * (A * kk);
  }
  if (U.water2.w > 0.5) {
    let c = astroPos();
    let al = U.water2.y; let cs = U.water2.x;
    var kk = U.water.w;
    if (lp && cs > 0.0) { kk = TAU * max(1.0, round(kk * cs * loopT / TAU)) / (cs * loopT); }
    // contact ripple around the legs  h = A e^{-αρ} sin(kρ - ωt)
    let dv = p - c;
    let rho = max(length(dv), 1e-4);
    let ph = kk * (rho - cs * t);
    let walking = U.anim3.x > 0.0;
    let env = U.water.z * select(1.0, 0.5, walking) * exp(-al * rho) * smoothstep(0.18, 0.45, rho);
    let dh = env * (kk * cos(ph) - al * sin(ph));
    let fade = 1.0 - smoothstep(0.15, 0.6, foot * kk / TAU);
    s.grad += fade * dh * dv / rho;
    s.lostVar += (1.0 - fade * fade) * 0.5 * dh * dh;
    // wading wake: rings emitted from alternating legs along the walked path
    if (walking) {
      let dtE = U.anim3.z; let v = U.anim3.x;
      let n0 = floor(t / dtE);
      let legX = 0.13 * U.astro.z / 1.85;
      for (var j = 0; j < 16; j++) {
        let sIdx = n0 - f32(j);
        let te = sIdx * dtE;
        let age = t - te;
        let side = select(-1.0, 1.0, (i32(sIdx) & 1) == 0);
        let src = vec2f(U.astro.x + side * legX, U.astro.y + v * te);
        let dw = p - src;
        let rr = max(length(dw), 1e-4);
        let front = cs * age + 0.15;
        if (rr > front + 0.4) { continue; }
        let win = 1.0 - smoothstep(front - 0.1, front + 0.4, rr);
        let e = U.water.z * 1.3 * exp(-al * rr - age / 2.2) * win;
        let ph2 = kk * (rr - front);
        let d2 = e * (kk * cos(ph2) - al * sin(ph2));
        s.grad += fade * d2 * dw / rr;
        s.lostVar += (1.0 - fade * fade) * 0.5 * d2 * d2;
      }
    }
  }
  return s;
}

fn fresnel(c: f32) -> f32 { return 0.02 + 0.98 * pow(1.0 - clamp(c, 0.0, 1.0), 5.0); }

// GGX visible-ish normal sample around n
fn sampleGGX(n: vec3f, alpha: f32, r: ptr<function, Rng>) -> vec3f {
  let u1 = rnd(r); let u2 = rnd(r);
  let ph = TAU * u1;
  let ct = sqrt((1.0 - u2) / (1.0 + (alpha * alpha - 1.0) * u2));
  let st = sqrt(1.0 - ct * ct);
  let t = normalize(select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0), abs(n.x) > 0.9));
  let tx = normalize(cross(t, n)); let ty = cross(n, tx);
  return normalize(tx * (st * cos(ph)) + ty * (st * sin(ph)) + n * ct);
}

fn equirectUV(d: vec3f) -> vec2f {
  return vec2f(atan2(d.x, d.z) / TAU + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI);
}
fn equirectDir(uv: vec2f) -> vec3f {
  let ph = (uv.x - 0.5) * TAU; let th = uv.y * PI;
  return vec3f(sin(th) * sin(ph), cos(th), sin(th) * cos(ph));
}

struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vsFull(@builtin(vertex_index) i: u32) -> VOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VOut;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
