// Lensed environment (local frame, equirect) used to light the astronaut.
@fragment fn fsEnv(v: VOut) -> @location(0) vec4f {
  let d = equirectDir(v.uv);
  if (d.y > 0.0) { return vec4f(traceSky(d), 1.0); }
  let r = vec3f(d.x, max(-d.y, 0.0005), d.z);
  return vec4f(fresnel(-d.y) * traceSky(normalize(r)), 1.0);
}
