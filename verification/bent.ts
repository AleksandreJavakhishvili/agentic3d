import stress from '../examples/contact-stress.json' with { type: 'json' }
import { simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

// The second contact's normal is (p,q,0)/25. Both spheres touching
// the middle body have a thousand times its mass in the Lean fixture.
export function* bentScenes(spin = 0, mass = 0.001, coefficients = [2, 5, 10, 20, 40]) {
  for (const [p, q] of [
    [24, 7],
    [20, 15],
    [15, 20],
  ])
    for (const m of coefficients) {
      const scene = structuredClone(stress)
      scene.physics.bodies.middle.mass = mass
      scene.parts.right.position = [2 + (2 * p) / 25, (2 * q) / 25, 0]
      for (const body of Object.values(scene.physics.bodies)) body.friction = m / 20
      Object.assign(scene.physics.bodies.left, { angularVelocity: [0, spin, 0] })
      yield { p, q, m, scene }
    }
}

export async function* bentImpacts(spin = 0, mass = 0.001, coefficients?: number[]) {
  for (const { p, q, m, scene } of bentScenes(spin, mass, coefficients)) {
    const frame = evaluate(scene)
    const run = await simulate(frame, 3, 3, {
      profile: true,
      observe: ['left', 'middle', 'right'],
      stop: { kind: 'violation' },
    })
    yield { p, q, m, run, end: run.frames.at(-1)!.motion! }
  }
}
