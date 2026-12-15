import { sceneSchema } from '../src/schema.js'
import stress from './contact-stress.json' with { type: 'json' }

// A one-tick force pulse must accelerate both heavy bodies through a light link.
export function jointStress(mount: 'fixed' | 'slider' | 'boundary' = 'fixed', spin = 0) {
  const first = { a: 'left', b: 'middle' }
  return sceneSchema.parse({
    ...stress,
    name: 'Joint stress',
    game: { ...stress.game, instructions: 'Watch the light link under a force pulse.' },
    physics: {
      ...stress.physics,
      bodies: {
        ...stress.physics.bodies,
        left: { ...stress.physics.bodies.left, velocity: [0, 0, 0], angularVelocity: [spin, 0, 0] },
      },
      joints: {
        first:
          mount !== 'fixed'
            ? { ...first, type: 'slider', axis: [0, 1, 0], limits: [mount === 'boundary' ? 0 : -1, 1] }
            : { ...first, type: 'fixed' },
        second: { type: 'fixed', a: 'middle', b: 'right' },
      },
      forces: [{ target: 'left', start: 3, end: 3, newtons: [1, 0, 0] }],
    },
  })
}
