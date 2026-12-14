// Solve an inelastic point contact in its orthonormal contact frame.
// The symmetric response maps impulse to relative velocity change.
// Eliminating normal load maintains closure even when spin couples
// the normal and tangent directions.
export function frictionImpulse(
  normal: number,
  u: number,
  v: number,
  mu: number,
  nn: number,
  nu: number,
  nv: number,
  uu: number,
  uv: number,
  vv: number,
): { n: number; j: number; k: number; sliding: boolean; limited?: boolean } {
  const load = -normal / nn
  const a = uu - (nu * nu) / nn,
    b = uv - (nu * nv) / nn,
    d = vv - (nv * nv) / nn
  const x = u + nu * load,
    y = v + nv * load
  // For sliding, final slip equals -lambda times tangent impulse.
  function trial(lambda: number) {
    const f = a + lambda,
      g = d + lambda
    const det = f * g - b * b
    const j = (b * y - g * x) / det,
      k = (b * x - f * y) / det
    const n = load - (nu * j + nv * k) / nn
    return { n, j, k, feasible: Math.hypot(j, k) <= mu * n }
  }
  // Ill-conditioned input falls back to the normal solution and is
  // counted explicitly instead of sending a nonfinite impulse.
  const fallback = () => ({ n: load, j: 0, k: 0, sliding: true, limited: true })
  if (!(a > 0 && d > 0 && a * d > b * b)) return fallback()
  const stick = trial(0)
  if (stick.feasible) return { ...stick, sliding: false }
  // When the tangent block is isotropic, radial clamping is exact.
  if (nu === 0 && nv === 0 && b === 0 && a === d) {
    const scale = (-mu * load) / Math.hypot(x, y)
    return { n: load, j: x * scale, k: y * scale, sliding: true }
  }
  let lo = 0
  // ||Jt|| <= ||slip|| / lambda for the positive tangent block.
  let hi = (2 * Math.hypot(x, y) * (1 / mu + Math.hypot(nu, nv) / nn)) / load
  let best = trial(hi)
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) * 0.5
    const result = trial(mid)
    if (result.feasible) {
      hi = mid
      best = result
    } else lo = mid
  }
  if (!best.feasible) return fallback()
  return { ...best, sliding: true }
}
