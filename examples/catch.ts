import { sceneSchema } from '../src/schema.js'
import base from './physics.json' with { type: 'json' }

export function catchScene() {
  const positions: number[] = [],
    indices: number[] = [],
    pins: number[] = []
  const n = 13
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = j * n + i
      positions.push(i, j, 0)
      if (!i || !j || i === n - 1 || j === n - 1) pins.push(k)
      if (i && j) indices.push(k - n - 1, k - n, k, k - n - 1, k, k - 1)
    }
  const frame: Record<string, unknown> = {}
  for (const sign of [-1, 1]) {
    frame['end' + (sign + 1)] = {
      shape: 'box',
      dimensions: [68, 4, 4],
      position: [0, sign * 32, 30],
      material: 'brass',
    }
    frame['side' + (sign + 1)] = {
      shape: 'box',
      dimensions: [4, 60, 4],
      position: [sign * 32, 0, 30],
      material: 'brass',
    }
    for (const j of [-1, 1])
      frame['leg' + (sign + 1) + (j + 1)] = {
        shape: 'cylinder',
        dimensions: [4, 4, 28],
        position: [sign * 32, j * 32, 14],
        material: 'brass',
      }
  }
  return sceneSchema.parse({
    ...base,
    name: 'Catch',
    assets: { weave: { positions, indices } },
    parts: {
      ...frame,
      net: {
        shape: 'mesh',
        asset: 'weave',
        dimensions: [60, 60, 60],
        position: [0, 0, 30],
        material: 'rim',
      },
      marble: { shape: 'sphere', dimensions: [16, 16, 16], position: [0, 0, 62], material: 'brass' },
      floor: { shape: 'box', dimensions: [400, 400, 3], position: [0, 0, -1.5], material: 'slate' },
    },
    physics: {
      backend: 'rapier',
      dt: 1 / 240,
      substeps: 6,
      bodies: { marble: { shape: 'sphere', type: 'dynamic', mass: 0.01 } },
      cloth: { net: { mass: 0.04, radius: 0.5, pins, damping: 2 } },
    },
    camera: { eye: [82, -146, 210], target: [0, 0, 32], span: 112 },
    exposure: 1.3,
  })
}
