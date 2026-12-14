import { sceneSchema } from '../src/schema.js'
import stress from './contact-stress.json' with { type: 'json' }

// At tick 3 two supports reach the center sphere with opposed prescribed
// velocities. No middle velocity can separate both contacts.
const support = { type: 'kinematic', shape: 'sphere', friction: 0, restitution: 0 }
const left = [-1, 0, 0],
  right = [5, 0, 0]
export const incompatibleSupports = sceneSchema.parse({
  ...stress,
  name: 'Incompatible supports',
  parts: {
    ...stress.parts,
    left: { ...stress.parts.left, position: left },
    right: { ...stress.parts.right, position: right },
  },
  physics: {
    ...stress.physics,
    bodies: {
      left: support,
      middle: { ...stress.physics.bodies.middle, mass: 1, restitution: 0 },
      right: support,
    },
  },
  game: { ...stress.game, player: 'middle' },
  animation: {
    duration: 0.1,
    tracks: [
      {
        target: 'parts.left.position',
        keys: [
          { time: 0, value: left },
          { time: 0.1, value: [3, 0, 0] },
        ],
      },
      {
        target: 'parts.right.position',
        keys: [
          { time: 0, value: right },
          { time: 0.1, value: [1, 0, 0] },
        ],
      },
    ],
  },
})
