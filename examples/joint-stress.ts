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

// The incoming sphere touches the right end at the end of a single
// integration interval. Its normal speed is independent of lateral speed.
export function jointImpact({
  mount = 'fixed',
  friction = 0,
  restitution = 1,
  sideSpeed = 0,
  ballMass = 1,
  linkMass = 0.001,
}: {
  mount?: Parameters<typeof jointStress>[0]
  friction?: number
  restitution?: number
  sideSpeed?: number
  ballMass?: number
  linkMass?: number
} = {}) {
  const scene = jointStress(mount)
  const physics = scene.physics!
  const dt = 1 / 240
  const right = { ...physics.bodies.right, friction, restitution }
  return sceneSchema.parse({
    ...scene,
    name: 'Joint impact',
    parts: { ...scene.parts, ball: { ...scene.parts!.right, position: [6.5, -sideSpeed * dt, 0] } },
    physics: {
      ...physics,
      dt,
      substeps: 1,
      forces: [],
      bodies: {
        ...physics.bodies,
        middle: { ...physics.bodies.middle, mass: linkMass },
        right,
        ball: { ...right, mass: ballMass, velocity: [-120, sideSpeed, 0] },
      },
    },
  })
}

type Hub = 'middle' | 'right' | 'left' | `extra${number}`

// Keep geometry and mass distribution identical while varying connectivity.
export function extendAssembly(
  scene: ReturnType<typeof jointStress>,
  length: number,
  hub?: Hub | readonly [Hub, ...Hub[]],
) {
  const physics = scene.physics!
  const positions = Array.from({ length }, (_, i) => -6 - 3 * i)
  let previous = 'left'
  const names = positions.map((x, i) => {
    const name = 'extra' + i
    scene.parts![name] = { ...scene.parts!.left, position: [x, 0, 0] }
    physics.bodies[name] = { ...physics.bodies.left }
    const a = typeof hub === 'string' ? hub : (hub?.[i % hub.length] ?? previous)
    if (a === name || !physics.bodies[a]) throw Error('Expected an earlier attachment body: ' + a)
    physics.joints![name] = { ...physics.joints!.second, a, b: name }
    previous = name
    return name
  })

  return { positions, names }
}
