import stress from './contact-stress.json' with { type: 'json' }
import { evaluate } from '../src/scene.js'

// A moving unit-mass sphere meets a touching line of stationary peers
// at tick three. All normal constraints activate simultaneously.
export function impactChain(count: number, friction = 0, spin = 0) {
  const keys = Array.from({ length: count }, (_, i) => 'ball' + i)
  const parts = Object.fromEntries(
    keys.map((k, i) => [k, { ...stress.parts.left, position: [i ? i * 2 : -3, 0, 0] }]),
  )
  const bodies = Object.fromEntries(
    keys.map((k, i) => [
      k,
      {
        ...(i ? stress.physics.bodies.right : stress.physics.bodies.left),
        friction,
        angularVelocity: [0, 0, i ? 0 : spin],
      },
    ]),
  )
  const frame = evaluate({ ...stress, game: undefined, parts, physics: { ...stress.physics, bodies } })
  return { frame, keys }
}
