// Independent static and straight-line references for a symmetric four-wheel rig.
import assert from 'node:assert/strict'
import { evaluate, openPhysics } from '../../src/sdk.ts'
import game from '../../examples/canal-sprint.json' with { type: 'json' }

for (const backend of ['native', 'rapier']) {
  for (const substeps of [1, 4]) {
    const scene = structuredClone(game)
    delete scene.game
    const { kart, west } = scene.physics.bodies
    Object.assign(scene.physics, { backend, substeps, bodies: { kart, west } })
    scene.parts.west.dimensions = [800, 800, 6]
    scene.parts.kart.position = [0, 0, 10]
    const { mass, vehicle } = kart
    const { radius, restLength, wheels, stiffness, driveN, grip } = vehicle
    const weight = (-mass * scene.physics.gravity[2]) / 1000
    const compression = (1000 * weight) / (wheels.length * stiffness)
    const world = await openPhysics(evaluate(scene))
    try {
      for (let i = 0; i < 180; i++) world.step()
      const heightError = Math.abs(
        world.motion('kart').centerMm[2] - (restLength + radius - compression),
      )
      assert.ok(heightError < 0.001, heightError)
      const loadError = Math.max(
        ...world.vehicleState().kart.wheels.map((w) => Math.abs(w.normalN - weight / wheels.length)),
      )
      assert.ok(loadError < 0.0001, loadError)
      const duration = 120
      let maxExcess = 0
      for (let i = 0; i < duration * 2; i++) {
        world.driveVehicle('kart', { throttle: 1, steer: i < duration ? 0 : 1 })
        world.step()
        if (i === duration - 1) {
          const speedError = Math.abs(
            world.motion('kart').velocityMmS[1] - (1000 * driveN * duration * scene.physics.dt) / mass,
          )
          assert.ok(speedError < 0.005, speedError)
          console.log({ backend, substeps, heightError, loadError, speedError })
        }
        for (const w of world.vehicleState().kart.wheels) {
          maxExcess = Math.max(
            maxExcess,
            Math.hypot(w.driveN, w.lateralN) - w.normalN * grip * west.friction,
          )
        }
      }
      assert.ok(maxExcess < 1e-10, maxExcess)
    } finally {
      world.free()
    }
  }
}
