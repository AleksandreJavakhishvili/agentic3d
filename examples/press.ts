import base from './physics.json' with { type: 'json' }

export function pressScene(physical: boolean, backend: 'native' | 'rapier' = 'native') {
  return {
    ...base,
    name: 'Bristle compression',
    physics: physical
      ? { backend, dt: 1 / 120, substeps: 2, bodies: { shoe: { type: 'kinematic', shape: 'box' } } }
      : undefined,
    materials: {
      ...base.materials,
      rim: { kind: 'matte', color: '#33b6ad', roughness: 0.48 },
      ivory: { kind: 'matte', color: '#e2e6db', roughness: 0.55 },
    },
    parts: {
      floor: { shape: 'box', dimensions: [400, 400, 4], position: [0, 0, -2], material: 'ivory' },
      pad: { shape: 'box', dimensions: [48, 24, 4], position: [0, 0, 2], material: 'slate' },
      shoe: { shape: 'box', dimensions: [19, 30, 4], position: [0, 0, 8], material: 'brass' },
      rod: {
        shape: 'cylinder',
        dimensions: [6, 6, 38],
        position: [0, 0, 21],
        material: 'slate',
        parent: 'shoe',
      },
    },
    fibers: {
      brush: {
        source: 'pad',
        ...(physical
          ? {
              dynamics: {
                frequencyHz: 12,
                bendHz: 18,
                damping: 16,
                solidContacts: ['shoe'],
                collisionIterations: 12,
              },
            }
          : { compressAgainst: 'shoe' }),
        material: 'rim',
        length: 9,
        count: 1800,
        radius: 0.29,
        variation: 0.08,
        spread: 0.09,
        mask: { axis: [0, 0, 1], minDot: 0.99 },
      },
    },
    camera: { eye: [42, -142, 54], target: [0, 0, 8], span: 72 },
    exposure: 1.25,
    animation: {
      duration: 2,
      tracks: [
        {
          target: 'parts.shoe.position',
          interpolation: 'smoothstep',
          keys: [
            [0, 20],
            [0.8, 8],
            [1.2, 8],
            [2, 20],
          ].map(([time, z]) => ({ time, value: [0, 0, z] })),
        },
      ],
    },
  }
}
