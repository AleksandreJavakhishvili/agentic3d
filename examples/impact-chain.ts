import stress from './contact-stress.json' with { type: 'json' }
import { evaluate } from '../src/scene.js'

// A moving unit-mass sphere meets a touching chain of stationary peers
// at tick three. All normal constraints activate simultaneously.
export function impactChain(count: number, friction = 0, spin = 0, bendAt = count, reverse = false) {
  const keys = Array.from({ length: count }, (_, i) => 'ball' + (reverse ? count - i : i))
  const parts = Object.fromEntries(
    keys.map((k, i) => {
      const offset = Math.max(0, i - bendAt)
      // Unit direction (24/25,7/25) beyond the optional bend.
      const position = offset ? [2 * bendAt + 1.92 * offset, 0.56 * offset, 0] : [i ? i * 2 : -3, 0, 0]
      return [k, { ...stress.parts.left, position }]
    }),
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
