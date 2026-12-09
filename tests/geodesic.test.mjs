// Validation of the Schwarzschild null-geodesic integrator (Phase 1 acceptance).
// Run: node tests/geodesic.test.mjs
import {
  trace, B_CRIT, staticObserverVelocity, impactParameter, nullConstraintResidual,
  diskRedshift, len, dot, norm,
} from '../src/physics/schwarzschild.js';

let fails = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  if (!ok) fails++;
}

// 1. Critical impact parameter from a distant observer: b_c = 3√3 M ≈ 5.19615
{
  const R = 5000;
  const captured = (b) => trace([b, 0, R], [0, 0, -1], { stepK: 0.01, rEscape: 6000 }).fate === 'horizon';
  let lo = 4, hi = 7;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; captured(m) ? (lo = m) : (hi = m); }
  const bc = (lo + hi) / 2;
  check('critical impact parameter', Math.abs(bc - B_CRIT) < 2e-3, `measured ${bc.toFixed(5)} vs 3√3 = ${B_CRIT.toFixed(5)}`);
}

// 2. Shadow angular radius for a static observer at r = 30 : sin α = b_c sqrt(1-2/r) / r
{
  const r = 30, x = [0, 0, r];
  const captured = (a) => {
    const d = [Math.sin(a), 0, -Math.cos(a)];
    return trace(x, staticObserverVelocity(x, d), { stepK: 0.01 }).fate === 'horizon';
  };
  let lo = 0.05, hi = 0.4;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; captured(m) ? (lo = m) : (hi = m); }
  const expected = Math.asin(B_CRIT * Math.sqrt(1 - 2 / r) / r);
  check('static-observer shadow radius', Math.abs(lo - expected) < 2e-4,
    `measured ${(lo * 180 / Math.PI).toFixed(4)}° vs ${(expected * 180 / Math.PI).toFixed(4)}°`);
  // and the static-observer velocity really gives b = r sinψ / sqrt(1-2/r)
  const v = staticObserverVelocity(x, [Math.sin(0.2), 0, -Math.cos(0.2)]);
  const b = impactParameter(x, v);
  const bExp = r * Math.sin(0.2) / Math.sqrt(1 - 2 / r);
  check('static-observer impact parameter', Math.abs(b - bExp) < 1e-9, `${b.toFixed(6)} vs ${bExp.toFixed(6)}`);
}

// 3. Null constraint (Binet invariant) conserved along a near-critical orbit
{
  const x0 = [B_CRIT + 1e-3, 0, 400];
  const b = impactParameter(x0, [0, 0, -1]);
  let worst = 0;
  const res = trace(x0, [0, 0, -1], {
    stepK: 0.04, rEscape: 500,
    onStep: (x, v) => { worst = Math.max(worst, Math.abs(nullConstraintResidual(x, v, b))); },
  });
  check('null constraint g_{μν}k^μk^ν = 0 (stepK 0.04)', worst < 1e-5 && res.fate === 'escape',
    `max |residual| = ${worst.toExponential(2)}, fate=${res.fate}, steps=${res.steps}`);
}

// 4. Step-size convergence of the final escape direction (the value the shader uses)
{
  const r = 30, x = [0, 0, r];
  const v = staticObserverVelocity(x, norm([0.17, 0.02, -1]));
  const ref = trace(x, v, { stepK: 0.005 }).v;
  for (const k of [0.08, 0.04, 0.02]) {
    const out = trace(x, v, { stepK: k }).v;
    const err = Math.acos(Math.min(1, dot(out, ref)));
    check(`convergence stepK=${k}`, err < (k > 0.05 ? 1e-3 : 2e-4), `angle error ${(err * 180 / Math.PI * 3600).toFixed(3)} arcsec`);
  }
}

// 5. Weak-field deflection: α ≈ 4/b + 15π/(4b²)
{
  const b = 200, R = 1e5;
  const out = trace([b, 0, R], [0, 0, -1], { stepK: 0.01, rEscape: 1.1e5 }).v;
  const defl = Math.acos(-out[2]);
  const expected = 4 / b + 15 * Math.PI / (4 * b * b);
  check('weak-field deflection', Math.abs(defl - expected) / expected < 2e-3,
    `${defl.toExponential(5)} vs ${expected.toExponential(5)}`);
}

// 6. Redshift sanity: face-on ray (no angular momentum about y) gives gravitational+transverse
//    shift g = sqrt(1-3/r) / sqrt(1-2/r_obs); approaching side is blueshifted.
{
  const g0 = diskRedshift(6, 0, 5, 1e9);
  check('disk redshift, zero L_y', Math.abs(g0 - Math.sqrt(0.5)) < 1e-9, `g = ${g0.toFixed(6)} (expected ${Math.sqrt(0.5).toFixed(6)})`);
  const gApp = diskRedshift(6, -1, 6, 1e9), gRec = diskRedshift(6, 1, 6, 1e9);
  check('Doppler asymmetry', gApp > 1 && gRec < 0.6, `approaching g=${gApp.toFixed(3)}, receding g=${gRec.toFixed(3)}`);
}

console.log(fails ? `\n${fails} test(s) FAILED` : '\nall tests passed');
process.exit(fails ? 1 : 0);
