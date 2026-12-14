// Physical pendulum with a cubical bob. The pivot is outside the bob.
// Use the arithmetic-geometric mean for the finite-amplitude elliptic integral.
import assert from 'node:assert/strict'
import { evaluate, openPhysics } from '../../src/sdk.ts'
import scene from '../../examples/glancing.json' with { type: 'json' }

const length = 250,
  side = 30,
  g = 9810,
  dt = 1 / 120
for (const angle of [0.1, 0.5]) {
  let a = 1,
    b = Math.cos(angle / 2)
  for (let i = 0; i < 6; i++) [a, b] = [(a + b) / 2, Math.sqrt(a * b)]
  const period = (2 * Math.PI * Math.sqrt((length ** 2 + side ** 2 / 6) / (g * length))) / a
  const cube = { shape: 'box', dimensions: [side, side, side], material: 'blue' }
  for (const backend of ['native', 'rapier'])
    for (const substeps of [1, 4]) {
      const frame = evaluate({
        ...scene,
        parts: {
          pivot: { ...cube, position: [0, 0, 0] },
          bob: { ...cube, position: [length * Math.sin(angle), 0, -length * Math.cos(angle)] },
        },
        physics: {
          backend,
          dt,
          substeps,
          gravity: [0, 0, -g],
          bodies: {
            pivot: { type: 'fixed', shape: 'box' },
            bob: { type: 'dynamic', shape: 'box', mass: 1 },
          },
          joints: { arm: { type: 'hinge', a: 'pivot', b: 'bob', axis: [0, 1, 0] } },
        },
      })
      const w = await openPhysics(frame)
      try {
        const crossings = []
        let last = w.transforms().bob[12],
          maxGap = 0,
          peak = 0
        for (let tick = 1; tick <= Math.ceil((5.25 * period) / dt); tick++) {
          w.step()
          const x = w.transforms().bob[12]
          maxGap = Math.max(maxGap, w.jointState().arm.gapMm)
          if (last > 0 && x <= 0) crossings.push((tick - 1 + last / (last - x)) * dt)
          if (tick * dt > 4.75 * period) peak = Math.max(peak, x)
          last = x
        }
        assert.ok(crossings.length >= 5)
        const measured = (crossings[4] - crossings[0]) / 4
        const periodError = Math.abs(measured / period - 1)
        const amplitudeRatio = peak / (length * Math.sin(angle))
        assert.ok(periodError < 0.0002)
        assert.ok(Math.abs(amplitudeRatio - 1) < (backend === 'native' ? 0.0005 : 0.01))
        assert.ok(maxGap < 0.002)
        console.log(
          JSON.stringify({
            angle,
            backend,
            substeps,
            period,
            measured,
            periodError,
            amplitudeRatio,
            maxGap,
          }),
        )
      } finally {
        w.free()
      }
    }
}
