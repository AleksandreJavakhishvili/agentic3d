// Check the jump interval against the closed form of semi-implicit Euler.
// Equal-height, flat piers, a vertical cylinder and full right input.
import assert from 'node:assert/strict'
import { createSession, evaluate } from '../../src/sdk.ts'
import game from '../../examples/beacon-steps.json' with { type: 'json' }

const { pip, pier3, pier4 } = game.parts
const { dt, gravity, bodies } = game.physics
const { speed, jumpSpeed } = bodies.pip.walk
const radius = pip.dimensions[0] / 2
const edge = pier3.position[0] + pier3.dimensions[0] / 2
const lip = pier4.position[0] - pier4.dimensions[0] / 2
const height = (part) => part.position[2] + part.dimensions[2] / 2
assert.equal(height(pier3), height(pier4))
const startZ = height(pier3) + pip.dimensions[2] / 2
const x = (tick) => pip.position[0] + tick * dt * speed
const rise = (n) => n * dt * jumpSpeed + (gravity[2] * dt ** 2 * n * (n + 1)) / 2
const flight = Math.ceil((2 * jumpSpeed) / (-gravity[2] * dt) - 1)
assert.ok(rise(flight - 1) > 0 && rise(flight) <= 0)

for (const backend of ['native', 'rapier']) {
  const frame = evaluate({ ...game, physics: { ...game.physics, backend } })
  const wins = []
  let maxHeightErrorMm = 0
  // Start just before the earliest landing and finish after the trailing
  // edge of the foot loses support. A zero-width overlap gives no support.
  for (let tick = 49; tick <= 70; tick++) {
    const takeoff = x(tick - 1)
    const canJump = takeoff - radius < edge
    const shouldWin = canJump && x(tick - 1 + flight) + radius > lip
    const session = await createSession(frame)
    try {
      for (let t = 1; t <= 160 && !session.finished; t++) {
        session.step({ x: 1, y: 0, action: t === tick })
        const n = t - tick + 1
        if (!canJump || n < 1 || n > flight) continue
        const state = session.snapshot()
        if (n === flight) {
          assert.equal(state.characters.pip.grounded, shouldWin, backend + ' landing at ' + tick)
        } else {
          const z = state.transforms.pip[14]
          maxHeightErrorMm = Math.max(maxHeightErrorMm, Math.abs(z - startZ - rise(n)))
        }
      }
      const result = session.snapshot()
      assert.equal(result.status, shouldWin ? 'won' : 'lost', backend + ' jump at ' + tick)
      if (shouldWin) wins.push(tick)
    } finally {
      session.free()
    }
  }
  assert.ok(maxHeightErrorMm < 0.001)
  console.log({
    backend,
    flight,
    first: wins[0],
    last: wins.at(-1),
    count: wins.length,
    maxHeightErrorMm,
  })
}
