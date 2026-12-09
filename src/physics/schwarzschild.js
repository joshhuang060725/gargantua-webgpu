// Schwarzschild null geodesics, geometric units G = c = M = 1.
// Horizon r = 2, photon sphere r = 3, critical impact parameter b_c = 3*sqrt(3).
//
// We use the exact "pseudo-Cartesian" form of the Schwarzschild null geodesic:
//   x'' = -3 h^2 x / r^5,   h = |x × x'| (conserved)
// whose orbit equation is the Binet form  u'' + u = 3 u^2  (u = 1/r, ' = d/dφ),
// i.e. exactly the Schwarzschild photon orbit. The same integrator is used by the
// WGSL shader (shaders/common.wgsl); this JS copy exists for validation tests.

export const R_HORIZON = 2;
export const R_PHOTON = 3;
export const B_CRIT = 3 * Math.sqrt(3);

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.sqrt(dot(a, a));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => mul(a, 1 / len(a));

/**
 * Convert a direction measured in the local orthonormal frame of a *static*
 * observer at position x into the coordinate velocity used by the integrator.
 * For a static observer the angle ψ to the radial direction satisfies
 *   b = r sinψ / sqrt(1 - 2/r)
 * which is achieved by shrinking the radial component by sqrt(1 - 2/r).
 */
export function staticObserverVelocity(x, dLocal) {
  const r = len(x);
  const rh = mul(x, 1 / r);
  const dr = dot(dLocal, rh);
  const dt = sub(dLocal, mul(rh, dr));
  return norm(add(mul(rh, dr * Math.sqrt(1 - 2 / r)), dt));
}

/**
 * Physical impact parameter b = L/E of the photon. Note: |x × v| is only the
 * integrator's parametrisation; the orbit (u'' + u = 3u^2) has first integral
 * u'^2 + u^2(1 - 2u) = 1/b^2, which is what fixes the physical b.
 */
export function impactParameter(x, v) {
  const r = len(x), u = 1 / r;
  const vr = dot(x, v) / r;
  const vt = len(cross(x, v)) / r;
  const up = -u * vr / vt;
  return 1 / Math.sqrt(up * up + u * u * (1 - 2 * u));
}

function accel(x, h2) {
  const r2 = dot(x, x);
  const r5 = r2 * r2 * Math.sqrt(r2);
  return mul(x, -3 * h2 / r5);
}

/** One RK4 step of (x, v). */
export function rk4(x, v, h2, dt) {
  const a1 = accel(x, h2);
  const x2 = add(x, mul(v, dt / 2)), v2 = add(v, mul(a1, dt / 2));
  const a2 = accel(x2, h2);
  const x3 = add(x, mul(v2, dt / 2)), v3 = add(v, mul(a2, dt / 2));
  const a3 = accel(x3, h2);
  const x4 = add(x, mul(v3, dt)), v4 = add(v, mul(a3, dt));
  const a4 = accel(x4, h2);
  return [
    add(x, mul(add(add(v, mul(add(v2, v3), 2)), v4), dt / 6)),
    add(v, mul(add(add(a1, mul(add(a2, a3), 2)), a4), dt / 6)),
  ];
}

/**
 * Trace a ray. Step size is proportional to r (same scheme as the shader).
 * Returns { fate: 'horizon' | 'escape' | 'maxsteps', x, v, steps, diskHits: [{x, ...}] }.
 */
export function trace(x0, v0, { stepK = 0.04, maxSteps = 4000, rEscape = 400, onStep } = {}) {
  let x = x0, v = norm(v0);
  const hv = cross(x, v);
  const h2 = dot(hv, hv);
  const diskHits = [];
  for (let i = 0; i < maxSteps; i++) {
    const r = len(x);
    if (r < R_HORIZON * 1.0005) return { fate: 'horizon', x, v, steps: i, diskHits };
    if (r > rEscape && dot(x, v) > 0) return { fate: 'escape', x, v: norm(v), steps: i, diskHits };
    const dt = stepK * Math.max(r - 1.5, 0.15) * Math.min(Math.max(r / 10, 1), 4);
    const [xn, vn] = rk4(x, v, h2, dt);
    if (x[1] * xn[1] < 0) {
      const f = x[1] / (x[1] - xn[1]);
      diskHits.push({ x: add(x, mul(sub(xn, x), f)) });
    }
    if (onStep) onStep(xn, vn, h2);
    x = xn; v = vn;
  }
  return { fate: 'maxsteps', x, v, steps: maxSteps, diskHits };
}

/**
 * Disk-frame redshift factor g = ν_obs / ν_emit for a thin Keplerian disk in the
 * equatorial plane (y = 0), rotating about +y, observed by a static observer at rObs.
 * hn = unit vector of x × v of the *backward-traced* ray, b = impact parameter.
 */
export function diskRedshift(rEmit, hnY, b, rObs) {
  const omega = Math.pow(rEmit, -1.5);
  const Ly = -b * hnY; // photon angular momentum (forward in time) about +y
  const gInf = Math.sqrt(1 - 3 / rEmit) / (1 - omega * Ly);
  return gInf / Math.sqrt(1 - 2 / rObs);
}

/** Binet invariant: (du/dφ)^2 + u^2 (1 - 2u) should equal 1/b^2 along a null geodesic. */
export function nullConstraintResidual(x, v, b) {
  const r = len(x);
  const u = 1 / r;
  const hv = cross(x, v);
  const vt = len(hv) / r; // tangential coordinate speed
  const vr = dot(x, v) / r;
  const dudphi = -vr / (r * vt) * u * r; // = -u * vr / vt
  return (dudphi * dudphi + u * u * (1 - 2 * u)) * b * b - 1;
}

export { len, dot, cross, norm };
