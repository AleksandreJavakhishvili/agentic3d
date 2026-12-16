import { writeFileSync } from 'node:fs'
import { evaluate, glb } from '../../src/sdk.js'
import type { Scene } from '../../src/types.js'
type P = [number, number, number]
const parts: NonNullable<Scene['parts']> = {}
function oval(name: string, material: string, position: P, dimensions: P) {
  parts[name] = { shape: 'sphere', material, position, dimensions }
}
oval('body', 'mint', [0, 0, 200], [146, 110, 144])
oval('head', 'ivory', [0, -3, 301], [188, 154, 146])
oval('glass', 'ink', [0, -54, 301], [156, 62, 102])
oval('button', 'gold', [0, -54, 200], [33, 14, 33])
for (const s of [-1, 1]) {
  const side = s < 0 ? 'left' : 'right'
  const x = s * 44
  oval(side + 'Eye', 'ice', [s * 31, -83, 306], [15, 9, 32])
  oval(side + 'Ear', 'gold', [s * 90, -3, 301], [28, 62, 68])
  oval(side + 'Arm', 'mint', [s * 78, -12, 203], [42, 52, 83])
  oval(side + 'Hand', 'ivory', [s * 83, -19, 170], [45, 50, 47])
  oval(side + 'Boot', 'gold', [x, -10, 26], [68, 94, 44])
  parts[side + 'Sole'] = {
    shape: 'cylinder',
    material: 'ink',
    position: [x, -10, 5],
    dimensions: [68, 94, 10],
  }
  for (const [name, z] of [
    ['Hip', 160],
    ['Knee', 100],
    ['Ankle', 40],
  ] as const)
    oval(side + name, 'ink', [x, 0, z], [32, 32, 32])
  for (const [name, z] of [
    ['Thigh', 130],
    ['Shin', 70],
  ] as const)
    parts[side + name] = {
      shape: 'cylinder',
      material: 'ink',
      position: [x, 0, z],
      dimensions: [26, 26, 60],
    }
}
const frame = evaluate({
  version: 1,
  name: 'Side step',
  generator: 'assembly',
  parameters: {},
  parts,
  materials: Object.fromEntries(
    Object.entries({
      mint: '#28a59a',
      ivory: '#fff4d5',
      ink: '#14233b',
      gold: '#fe8233',
      ice: '#a0fff3',
    }).map(([id, color]) => [id, { kind: 'matte', color, roughness: 0.44 }]),
  ),
  camera: { eye: [460, -1060, 425], target: [0, 0, 185], span: 460 },
  exposure: 0,
  lights: {
    key: {
      position: [-240, -360, 580],
      target: [0, 0, 180],
      size: 340,
      power: 990000,
      color: '#fff1da',
    },
  },
})
writeFileSync(new URL('agentic3d/start.json', import.meta.url), JSON.stringify(frame.scene))
writeFileSync(new URL('blender/start.glb', import.meta.url), await glb(frame, { shot: false }))
