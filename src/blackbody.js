// Blackbody radiance -> linear Rec.709, via CIE 1931 2° CMFs (Wyman, Sloan & Shirley 2013 fit).
// Absolute scale: luminance Y(6500 K) = 1, so brightness follows Planck's law (∝ T^4 bolometric).
const g = (l, mu, s1, s2) => { const t = (l - mu) / (l < mu ? s1 : s2); return Math.exp(-0.5 * t * t); };
const cmf = (l) => [
  1.056 * g(l, 599.8, 37.9, 31.0) + 0.362 * g(l, 442.0, 16.0, 26.7) - 0.065 * g(l, 501.1, 20.4, 26.2),
  0.821 * g(l, 568.8, 46.9, 40.5) + 0.286 * g(l, 530.9, 16.3, 31.1),
  1.217 * g(l, 437.0, 11.8, 36.0) + 0.681 * g(l, 459.0, 26.0, 13.8),
];
function xyz(T) {
  let X = 0, Y = 0, Z = 0;
  for (let l = 380; l <= 780; l += 2) {
    const m = l * 1e-9;
    const B = 1 / (Math.pow(m, 5) * (Math.exp(1.4388e-2 / (m * T)) - 1));
    const [x, y, z] = cmf(l);
    X += B * x; Y += B * y; Z += B * z;
  }
  return [X, Y, Z];
}
export const BB_N = 512, BB_TMIN = 300, BB_TMAX = 60000;
export function blackbodyLUT() {
  const ref = xyz(6500)[1];
  const out = new Float32Array(BB_N * 4);
  for (let i = 0; i < BB_N; i++) {
    const T = Math.pow(2, Math.log2(BB_TMIN) + (Math.log2(BB_TMAX) - Math.log2(BB_TMIN)) * i / (BB_N - 1));
    const [X, Y, Z] = xyz(T).map((v) => v / ref);
    out[i * 4 + 0] = 3.2406 * X - 1.5372 * Y - 0.4986 * Z;
    out[i * 4 + 1] = -0.9689 * X + 1.8758 * Y + 0.0415 * Z;
    out[i * 4 + 2] = 0.0557 * X - 0.2040 * Y + 1.0570 * Z;
    out[i * 4 + 3] = Y;
  }
  return out;
}
