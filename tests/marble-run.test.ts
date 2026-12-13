import assert from 'node:assert/strict'
import test from 'node:test'
import course from '../examples/marble-run.json' with { type: 'json' }
import { simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

const route = ['launch', 'highStop', 'return', 'midStop', 'sprint', 'lowStop', 'tray']

for (const backend of ['rapier', 'native']) {
  test(`marble run on ${backend} keeps both marbles in their lanes through all three drops`, async () => {
    const frame = evaluate({ ...course, physics: { ...course.physics, backend } })
    const stepsPerFrame = 1 / (24 * course.physics.dt)
    assert.ok(Number.isInteger(stepsPerFrame))
    // Inspect every substep so brief impacts between movie frames count.
    const { frames } = await simulate(frame, 4 * 24 * stepsPerFrame, 1)

    for (const marble of ['gold', 'ruby'] as const) {
      const touched = new Set<string>()
      const start = course.parts[marble].position
      for (const { step, transforms, contacts } of frames) {
        const m = transforms[marble]
        const label = `${marble} at step ${step}`
        // Nominal center limits are ±124 at the stops and 18 above the origin
        // on the tray. Allow a few mm of transient penetration on impact.
        assert.ok(Math.abs(m[12]) <= 127, `${label} passed an end stop`)
        assert.ok(Math.abs(m[13] - start[1]) <= 4, `${label} left its lane`)
        assert.ok(m[14] >= 15 && m[14] <= start[2] + 1, `${label} escaped vertically`)
        for (const [a, b] of contacts) {
          if (a === marble) touched.add(b)
          if (b === marble) touched.add(a)
        }
      }
      // The initially forward local X axis should turn past 90° on the first ramp.
      assert.ok(
        frames.slice(0, 12 * stepsPerFrame).some((f) => f.transforms[marble][0] < 0),
        marble,
      )
      assert.ok(touched.has(marble === 'gold' ? 'launchFront' : 'launchBack'))
      assert.deepEqual(
        [...touched].filter((name) => route.includes(name)),
        route,
        marble,
      )
      assert.ok(Math.abs(frames.at(-1)!.transforms[marble][14] - 18) < 0.25)
    }
  })
}
