import { sphere } from '../../verification/central.ts'
import { constraint } from '../../src/physics/impulse.ts'
import { refineFriction } from '../../src/physics/friction-block.ts'
import { Vector3 } from 'three'
import assert from 'node:assert/strict'

// Include group layout, solver dispatch and application to bodies. Reset the
// independent hub problem outside the timed region for each repetition.
for (const count of [4, 32, 128]) {
  const hub = { ...sphere(1, 0), radius: 0 }
  const leaves = Array.from({ length: count }, () => ({ ...sphere(1, 0), radius: 0 }))
  const group = leaves.map((b) => constraint(b, hub, new Vector3(), new Vector3(1, 0, 0), 0.5, 0, 0))
  const times = []
  for (let i = 0; i < 400; i++) {
    for (const c of group) {
      c.normal.apply(0)
      c.u.applyPair(0, c.v, 0)
    }
    hub.velocity.set(0, 0, 0)
    for (const b of leaves) b.velocity.set(-count - 1, 1, 0)
    const start = performance.now()
    const ok = refineFriction(group)
    const elapsed = performance.now() - start
    assert.ok(ok && Math.abs(hub.velocity.x + count) < 1e-8)
    if (i >= 100) times.push(elapsed * 1000)
  }
  times.sort((a, b) => a - b)
  console.log(JSON.stringify({ count, medianMicroseconds: +times[150].toFixed(2) }))
}
