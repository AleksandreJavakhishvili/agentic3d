import { sceneSchema } from '../src/schema.js'
import base from './physics.json' with { type: 'json' }

// The same fixed-step motion drives studio samples and game replays.
export function brushScene(backend: 'native' | 'rapier' = 'native') {
  return sceneSchema.parse({
    ...base,
    name: 'Brush',
    materials: { ...base.materials, tuft: { kind: 'matte', color: '#ef9b48', roughness: 0.65 } },
    parts: {
      floor: { shape: 'box', dimensions: [240, 240, 2], position: [0, 0, -1], material: 'slate' },
      carriage: { shape: 'box', dimensions: [21, 12, 2], position: [-10, 0, 1.05], material: 'brass' },
      pad: {
        shape: 'box',
        dimensions: [20, 11, 1],
        position: [0, 0, 1.5],
        parent: 'carriage',
        material: 'rim',
      },
    },
    fibers: {
      pile: {
        source: 'pad',
        material: 'tuft',
        length: 10,
        radius: 0.21,
        count: 1152,
        variation: 0.08,
        spread: 0.09,
        mask: { axis: [0, 0, 1], minDot: 0.99 },
        dynamics: { frequencyHz: 9, bendHz: 12, damping: 12 },
      },
    },
    physics: {
      backend,
      dt: 1 / 120,
      substeps: 2,
      bodies: { carriage: { type: 'kinematic', shape: 'box' } },
    },
    animation: {
      duration: 1.2,
      tracks: [
        {
          target: 'parts.carriage.position',
          keys: [
            [0, -10],
            [0.15, -10],
            [0.28, 10],
            [0.55, 10],
            [0.68, -10],
            [1.2, -10],
          ].map(([time, x]) => ({ time, value: [x, 0, 1.05] })),
        },
      ],
    },
    camera: { eye: [29, -105, 46], target: [0, 0, 7], span: 54 },
    exposure: 1.25,
  })
}
