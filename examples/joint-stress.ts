import { sceneSchema } from '../src/schema.js'
import stress from './contact-stress.json' with { type: 'json' }

// A one-tick force pulse must accelerate both heavy bodies through a light link.
export function jointStress(
  mount:
    | 'fixed'
    | 'slider'
    | 'boundary'
    | 'motor'
    | 'predictive'
    | 'exponential'
    | 'sustained'
    | 'redundant' = 'fixed',
  spin = 0,
) {
  const drive = mount === 'redundant' ? 'exponential' : mount
  const second = { type: 'fixed', a: 'middle', b: 'right' }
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
            ? {
                ...first,
                type: 'slider',
                axis: [0, 1, 0],
                limits: [mount === 'slider' ? -1 : 0, 1],
                ...(drive === 'motor' ||
                drive === 'predictive' ||
                drive === 'exponential' ||
                drive === 'sustained'
                  ? {
                      motor: {
                        velocity: 0,
                        damping: 60,
                        maxEffort: 100,
                        predictTravel:
                          drive === 'exponential' || drive === 'sustained'
                            ? drive
                            : drive === 'predictive',
                      },
                    }
                  : {}),
              }
            : { ...first, type: 'fixed' },
        // Duplicate constraints intentionally exercise the singular fallback.
        ...(mount === 'redundant' ? { parallel: second } : {}),
        second,
      },
      forces: [{ target: 'left', start: 3, end: 3, newtons: [1, 0, 0] }],
    },
  })
}

// Two supports demand different velocities from the same body starting
// at tick 3. Even a rank-aware solver cannot satisfy both prescriptions.
export function conflictingMounts(kind: 'linear' | 'angular' | 'axial' = 'linear') {
  const scene = jointStress()
  const physics = scene.physics!
  const angular = kind === 'angular'
  const base = angular ? [0, 0, 0] : [-3, 0, 0]
  return sceneSchema.parse({
    ...scene,
    name: 'Conflicting mounts',
    game: {
      ...scene.game,
      player: 'middle',
      instructions: 'Watch the center body when its left support starts moving.',
    },
    physics: {
      ...physics,
      forces: [],
      bodies: {
        left: { type: 'kinematic', shape: 'sphere' },
        middle: physics.bodies.middle,
        right: { type: 'fixed', shape: 'sphere' },
      },
      joints: {
        ...physics.joints,
        first:
          kind === 'axial'
            ? { type: 'slider', a: 'left', b: 'middle', axis: [1, 0, 0], limits: [0, 1] }
            : physics.joints!.first,
      },
    },
    animation: {
      duration: 0.1,
      tracks: [
        {
          target: angular ? 'parts.left.rotation' : 'parts.left.position',
          keys: [
            { time: 0, value: base },
            { time: 2 / 120, value: base },
            { time: 0.1, value: angular ? [45, 0, 0] : [-2, 0, 0] },
          ],
        },
      ],
    },
  })
}
