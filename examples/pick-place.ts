import { sceneSchema } from '../src/schema.js'
import base from './physics.json' with { type: 'json' }

// Only the two guide bodies have position tracks. The load is free throughout.
export function pickPlace(backend: 'native' | 'rapier' = 'native', friction = 0.8, hz = 240) {
  const parts: Record<string, unknown> = {},
    bodies: Record<string, unknown> = {},
    springs: Record<string, unknown> = {},
    tracks = []
  function box(
    name: string,
    material: string,
    position: number[],
    dimensions: number[],
    type: 'dynamic' | 'kinematic' | 'fixed',
    mass = 0.05,
  ) {
    parts[name] = { shape: 'box', position, dimensions, material }
    bodies[name] = {
      shape: 'box',
      type,
      friction: type === 'fixed' ? 0.4 : friction,
      ...(type === 'dynamic' ? { mass } : {}),
      ...(type === 'kinematic' ? { collidesWith: [] } : {}),
    }
  }
  box('floor', 'slate', [0, 20, -3], [100, 120, 6], 'fixed')
  box('block', 'brass', [0, 0, 14], [24, 24, 28], 'dynamic')
  for (const sign of [-1, 1]) {
    const id = sign < 0 ? 'left' : 'right',
      guide = id + 'Guide'
    box(id, 'rim', [sign * 22, 0, 14], [8, 24, 20], 'dynamic', 0.08)
    box(guide, 'slate', [sign * 30, 0, 14], [5, 24, 20], 'kinematic')
    let j = 0
    for (const y of [-10, 10])
      for (const z of [-9, 9]) {
        springs[id + j++] = {
          a: id,
          b: guide,
          anchorA: [0, y, z],
          anchorB: [-sign * 8, y, z],
          restLength: 0,
          stiffness: 500,
          damping: 6,
          mode: 'point',
        }
      }
    tracks.push({
      target: 'parts.' + guide + '.position',
      interpolation: 'smoothstep',
      keys: [
        [0, 30, 0, 14],
        [0.2, 23, 0, 14],
        [0.3, 23, 0, 14],
        [0.6, 23, 0, 54],
        [0.9, 23, 40, 54],
        [1, 23, 40, 54],
        [1.15, 30, 40, 54],
      ].map(([time, x, y, z]) => ({ time, value: [sign * x, y, z] })),
    })
  }
  return sceneSchema.parse({
    ...base,
    name: 'Friction grip and release',
    camera: { eye: [125, -175, 115], target: [0, 20, 28], span: 148 },
    parts,
    physics: { bodies, springs, backend, dt: 1 / hz },
    animation: { duration: 1.4, tracks },
  })
}
