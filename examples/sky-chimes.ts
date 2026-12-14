import { catchScene } from './catch.js'
import { sceneSchema } from '../src/schema.js'

export function skyChimes() {
  const base = catchScene()
  const targets = ['west', 'center', 'east']
  const pair = ['marble', 'net']
  const parts = { ...base.parts }
  parts.floor = { ...parts.floor, dimensions: [600, 600, 3], material: 'night' }
  for (const [i, d] of [104, 102, 96, 95].entries()) {
    parts['inlay' + i] = {
      shape: 'cylinder',
      position: [0, 0, 0.025 + i * 0.05],
      dimensions: [d, d, 0.05],
      material: ['brass', 'slate', 'rim', 'slate'][i],
    }
  }
  for (const x of [-32, 32])
    for (const y of [-32, 32]) {
      const suffix = String(x + 32) + 'x' + (y + 32)
      parts['foot' + suffix] = {
        shape: 'cylinder',
        position: [x, y, 1.3],
        dimensions: [7, 7, 2.2],
        material: 'brass',
      }
      parts['cap' + suffix] = {
        shape: 'sphere',
        position: [x, y, 32],
        dimensions: [3, 3, 2],
        material: 'rim',
      }
    }
  const points = [0, 0, 1, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0, 0, 0, -1]
  const faces = [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1, 5, 2, 1, 5, 3, 2, 5, 4, 3, 5, 1, 4]
  const crystal = {
    positions: faces.flatMap((i) => points.slice(i * 3, i * 3 + 3)),
    indices: faces.map((_, i) => i),
  }
  parts.marble = { ...parts.marble, position: [0, 0, 54] }
  for (const [i, key] of targets.entries()) {
    parts[key] = {
      shape: 'mesh',
      asset: 'crystal',
      dimensions: [9, 9, 14],
      position: [(i - 1) * 22, 0, 76],
      material: 'coral',
    }
  }
  return sceneSchema.parse({
    ...base,
    name: 'Sky Chimes',
    parts,
    assets: { ...base.assets, crystal },
    animation: {
      duration: 3,
      loop: true,
      tracks: targets.map((key, i) => ({
        target: 'parts.' + key + '.rotation',
        keys: [0, 1, 2, 3].map((time) => ({ time, value: [0, 0, 120 * time + 19 * i] })),
      })),
    },
    materials: {
      ...base.materials,
      night: { kind: 'matte', color: '#132037', roughness: 0.68 },
      coral: { kind: 'matte', color: '#ff6041', roughness: 0.35 },
    },
    physics: {
      ...base.physics,
      bodies: { ...base.physics!.bodies, floor: { type: 'fixed', shape: 'box' } },
      gravity: [0, 0, -1100],
      dt: 1 / 120,
      substeps: 2,
    },
    camera: { eye: [16, -182, 116], target: [0, 0, 40], span: 118 },
    game: {
      mode: 'sandbox',
      player: 'marble',
      goal: 3,
      instructions:
        'Steer left and right. Tap Space or Action on the net to jump. Collect three crystals in 20 seconds without falling off.',
      entities: {
        marble: { controller: { speed: 88, response: 22 } },
        ...Object.fromEntries(targets.map((key) => [key, { sensor: { radius: 12 } }])),
      },
      rules: [
        {
          on: { type: 'contact', entity: 'marble', other: 'floor' },
          actions: [{ type: 'finish', status: 'lost' }],
        },
        {
          on: { type: 'action' },
          touching: pair,
          actions: [{ type: 'impulse', target: 'marble', vector: [0, 0, 3.1] }],
        },
        ...targets.map((entity) => ({
          on: { type: 'enter', entity },
          once: true,
          actions: [
            { type: 'score', amount: 1 },
            { type: 'enable', target: entity, value: false },
          ],
        })),
        { on: { type: 'timer', ticks: 2400 }, actions: [{ type: 'finish', status: 'lost' }] },
      ],
    },
  })
}
