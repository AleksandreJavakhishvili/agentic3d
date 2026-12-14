import { Vector3 } from 'three'
import { sphere } from './central.js'
import { constraint } from '../src/physics/impulse.js'
import { impactAudit } from '../src/physics/impact-audit.js'

// Unit mass against a stationary plane. The lever is (-1,0,0).
export function oblique(mu: number, vy: number, vz: number, iy: number, iz: number, skip = false) {
  const a = { ...sphere(1, -2), radius: 0, instance: { name: 'slider' } }
  const b = { ...sphere(Infinity, 0), radius: 0, instance: { name: 'plane' } }
  a.invInertia.set(2, iy, iz)
  a.velocity.set(-2, vy, vz)
  const n = new Vector3(1, 0, 0),
    point = new Vector3(-1, 0, 0)
  const audit = impactAudit()
  audit.begin(1, 1, 1)
  const receipts = audit.record(a, b, { n, points: [point], overlap: 0 }, mu, 0, 0)
  const solve = constraint(a, b, point, n, mu, 0, 0, receipts)
  for (let i = 0; i < 256; i++) if (solve(!skip) < 1e-11) break
  audit.finish()
  return { velocity: a.velocity, spin: a.spin, impulse: receipts[0](), report: audit.snapshot() }
}

export function* frictionImpacts() {
  for (const [iy, iz] of [
    [4, 2],
    [2, 4],
    [2, 2],
  ]) {
    for (const [vy, vz] of [
      [4, 3],
      [-3, 4],
      [1, -1],
      [0, 2],
      [0, 0],
    ]) {
      for (const mu of [0, 0.25, 0.5, 1, 2]) {
        yield { mu, vy, vz, iy, iz, ...oblique(mu, vy, vz, iy, iz) }
      }
    }
  }
}
