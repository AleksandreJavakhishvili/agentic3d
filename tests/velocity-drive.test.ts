import assert from 'node:assert/strict'
import test from 'node:test'
import { velocityDrive } from '../src/physics/velocity-drive.js'

test('integrated drive agrees with independent midpoint integration through both effort limits', () => {
  // With damping 10 and cap 4, a demand of 10 starts saturated.
  // A load of 8 pushes the speed through the target and into braking saturation.
  const duration = 0.4,
    cap = 4,
    damping = 10
  for (const target of [-1, 0, 1])
    for (const load of [-8, -4, -2, 0, 2, 4, 8]) {
      const acceleration = (v: number) => load + Math.max(-cap, Math.min(cap, damping * (target - v)))
      let x = 0,
        v = 0
      const n = 20000,
        h = duration / n
      for (let i = 0; i < n; i++) {
        const mid = v + (h * acceleration(v)) / 2
        x += h * mid
        v += h * acceleration(mid)
      }
      const { impulse, drift } = velocityDrive(duration, target, damping, load, cap)
      assert.ok(Math.abs(impulse) <= cap * duration)
      assert.ok(Math.abs(drift) <= (cap * duration) / 2)
      assert.ok(Math.abs(v - (impulse + load * duration)) < 2e-8)
      assert.ok(Math.abs(x - duration * (drift + (load * duration) / 2)) < 2e-8)
    }
})

test('tiny damping steps retain half the starting acceleration in the mean speed', () => {
  const { impulse, drift } = velocityDrive(1e-12, 1, 1, 0, 10)
  assert.ok(Math.abs(impulse - 1e-12) < 1e-24)
  assert.ok(Math.abs(drift - 5e-13) < 1e-24)
})
