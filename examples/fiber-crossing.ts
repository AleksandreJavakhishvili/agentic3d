import { sceneSchema } from '../src/sdk.js'
import { pressScene } from './press.js'

// A single tapered bristle for checking crossing times against a moving solid.
export function crossingScene(
  backend: 'native' | 'rapier',
  shape: string,
  position: number[],
  mass = false,
  velocity = [0, 0, -60],
  ccd = false,
) {
  const scene = pressScene(true, backend)
  const brush = scene.fibers.brush
  if (!('dynamics' in brush)) throw Error('Expected a physical brush')
  return sceneSchema.parse({
    ...scene,
    name: 'Fiber crossing',
    camera: { eye: [-9, -25, 13], target: [-9, 5, 6], span: 15 },
    animation: undefined,
    parts: {
      pad: { ...scene.parts.pad, position: [0, 0, 0] },
      shoe: { ...scene.parts.shoe, shape, dimensions: [2, 2, 2], position },
    },
    fibers: {
      brush: { ...scene.fibers.brush, count: 1, dynamics: { ...brush.dynamics, ccd } },
    },
    physics: {
      backend,
      dt: 1 / 120,
      gravity: [0, 0, 0],
      ...(mass ? { strandNodeMassKg: 1 } : {}),
      bodies: { shoe: { type: 'dynamic', shape, mass: 1, velocity } },
    },
  })
}

export function movingCrossing(backend: 'native' | 'rapier' = 'native') {
  const scene = crossingScene(backend, 'sphere', [-14, 5, 4.7], false, [1080, 40, 25], true)
  Object.assign(scene.physics!.bodies, {
    pad: { type: 'dynamic', shape: 'box', mass: 1, velocity: [120, 0, 0], angularVelocity: [0, 0, 1] },
  })
  return scene
}

export function frictionCrossing(backend: 'native' | 'rapier', coefficient: number) {
  const scene = movingCrossing(backend)
  scene.fibers!.brush.dynamics!.solidFriction = coefficient
  scene.physics!.strandNodeMassKg = 0.1
  return scene
}
