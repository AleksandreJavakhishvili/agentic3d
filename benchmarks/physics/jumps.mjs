// Check the jump interval against independent height and overlap predictions.
// Flat stair approach, a vertical cylinder and full right input.
import assert from 'node:assert/strict'
import { createSession, evaluate } from '../../src/sdk.ts'
import game from '../../examples/beacon-steps.json' with { type: 'json' }

const { pip, pier2, pier3, pier4 } = game.parts
const { dt, gravity, bodies } = game.physics
const { speed, jumpSpeed } = bodies.pip.walk
const radius = pip.dimensions[0] / 2
const edge = pier3.position[0] + pier3.dimensions[0] / 2
const lip = pier4.position[0] - pier4.dimensions[0] / 2
const height = (part) => part.position[2] + part.dimensions[2] / 2
assert.equal(height(pier3), height(pier4))
const approach = pier3.position[0] - pier3.dimensions[0] / 2
const x = (tick) => pip.position[0] + tick * dt * speed
async function check(backend, mode, substeps) {
  const h = dt / substeps
  const offset = mode === 'semiImplicit' ? 1 : 0
  const rise = (n) => n * h * jumpSpeed + (gravity[2] * h ** 2 * n * (n + offset)) / 2
  // Descending root for the destination height, including attempts
  // that launch from the lower stair before reaching the last pier.
  function crossing(delta) {
    const v = jumpSpeed + (gravity[2] * h * offset) / 2
    const n = Math.ceil((v + Math.sqrt(v * v + 2 * gravity[2] * delta)) / (-gravity[2] * h))
    assert.ok(rise(n - 1) > delta && rise(n) <= delta)
    return n
  }
  const walk = { ...bodies.pip.walk, flight: mode }
  const frame = evaluate({
    ...game,
    physics: { ...game.physics, backend, substeps, bodies: { ...bodies, pip: { ...bodies.pip, walk } } },
  })
  const label = [backend, mode, substeps].join(' ')
  const wins = []
  let maxHeightErrorMm = 0
  // Start just before the earliest landing and finish after the trailing
  // edge of the foot loses support. A zero-width overlap gives no support.
  for (let tick = 47; tick <= 70; tick++) {
    const takeoff = x(tick - 1)
    const from = takeoff + radius > approach ? pier3 : pier2
    const startZ = height(from) + pip.dimensions[2] / 2
    const flight = crossing(height(pier4) - height(from))
    const canJump = takeoff - radius < edge
    const shouldWin = canJump && x(tick - 1 + flight / substeps) + radius > lip
    let checkedLanding = false
    const session = await createSession(frame)
    try {
      for (let t = 1; t <= 160 && !session.finished; t++) {
        session.step({ x: 1, y: 0, action: t === tick })
        const n = (t - tick + 1) * substeps
        if (!canJump || n < 1 || n - substeps >= flight) continue
        const state = session.snapshot()
        if (n >= flight) {
          checkedLanding = true
          assert.equal(state.characters.pip.grounded, shouldWin, label + ' landing at ' + tick)
        } else {
          const z = state.transforms.pip[14]
          maxHeightErrorMm = Math.max(maxHeightErrorMm, Math.abs(z - startZ - rise(n)))
        }
      }
      assert.equal(checkedLanding, canJump, label + ' missing landing sample at ' + tick)
      const result = session.snapshot()
      assert.equal(result.status, shouldWin ? 'won' : 'lost', label + ' jump at ' + tick)
      if (shouldWin) wins.push(tick)
    } finally {
      session.free()
    }
  }
  assert.ok(maxHeightErrorMm < 0.001, label + ' height error ' + maxHeightErrorMm)
  console.log({
    backend,
    mode,
    substeps,
    levelFlightTicks: crossing(0) / substeps,
    first: wins[0],
    last: wins.at(-1),
    count: wins.length,
    maxHeightErrorMm,
  })
}

for (const backend of ['native', 'rapier']) {
  for (const mode of ['ballistic', 'semiImplicit']) {
    for (const substeps of [1, 2, 4, 8]) await check(backend, mode, substeps)
  }
}
