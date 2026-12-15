// Hold the analytical acceleration constant while increasing the load on the mounts.
import assert from 'node:assert/strict'
import { evaluate, openPhysics } from '../../src/sdk.ts'
import rotor from '../../examples/weighted-rotor.json' with { type: 'json' }

async function measure(scene) {
  const world = await openPhysics(evaluate(scene))
  try {
    const trace = []
    let speedErrorRadS = 0,
      angleErrorRad = 0,
      gapMm = 0
    for (let tick = 1; tick <= 120; tick++) {
      world.step()
      const state = world.jointState()
      const { speedRadS, angleRad } = state.spindle
      const time = tick * world.dt
      speedErrorRadS = Math.max(speedErrorRadS, Math.abs(speedRadS - 2 * time))
      angleErrorRad = Math.max(angleErrorRad, Math.abs(angleRad - time ** 2))
      gapMm = Math.max(gapMm, ...Object.values(state).map((j) => j.gapMm))
      trace.push([speedRadS, angleRad])
    }
    assert.ok([speedErrorRadS, angleErrorRad, gapMm].every(Number.isFinite))
    return { trace, speedErrorRadS, angleErrorRad, gapMm }
  } finally {
    world.free()
  }
}

for (const backend of ['native', 'rapier'])
  for (const massKg of [1, 5, 20])
    for (const substeps of [1, 2, 4, 8]) {
      const scene = structuredClone(rotor)
      const { bodies, joints } = scene.physics
      scene.physics.backend = backend
      scene.physics.substeps = substeps
      bodies.east.mass = bodies.west.mass = massKg
      // I = beam inertia + two translated box inertias about the shaft.
      const inertia = (1.5 * (30 ** 2 + 4 ** 2)) / 12 + 2 * massKg * (6 + 12 ** 2)
      joints.spindle.motor.maxEffort = 2 * inertia
      const { trace, ...peaks } = await measure(scene)
      joints.spindle.limits = [-2, 2]
      const limited = await measure(scene)
      const idleLimitDeltaRadS = Math.max(
        ...trace.map(([speed], i) => Math.abs(speed - limited.trace[i][0])),
      )
      const result = { backend, massKg, substeps, ...peaks, idleLimitDeltaRadS }
      if (backend === 'native') {
        assert.deepEqual(limited.trace, trace)
        delete joints.spindle.limits
        joints.spindle.motor.predictTravel = 'exponential'
        const { speedErrorRadS, angleErrorRad, gapMm } = await measure(scene)
        result.exponential = { speedErrorRadS, angleErrorRad, gapMm }
      }
      console.log(JSON.stringify(result))
    }
