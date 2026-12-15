import { fixedBatch } from './rigid-runtime.js'

let scratch: ReturnType<typeof fixedBatch> | undefined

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
  const { packet: p, run } = (scratch ??= fixedBatch('point_friction_v1', 13))
  p.set([normal, u, v, mu, nn, nu, nv, uu, uv, vv])
  const code = run()
  if (code < 0) throw Error('Invalid point friction query')
  return { n: p[10], j: p[11], k: p[12], sliding: code !== 0, ...(code === 2 ? { limited: true } : {}) }
}
