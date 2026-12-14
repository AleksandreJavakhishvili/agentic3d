// Source for the portable game scene. All course positions are studio coordinates.
import { DodecahedronGeometry, TorusGeometry, CylinderGeometry } from 'three'
import { serialize } from '../src/geometry.js'

import { mkdtemp, rm, writeFile, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type V = [number, number, number]
const parts: Record<string, object> = {}
function add(
  id: string,
  shape: string,
  material: string,
  position: V,
  dimensions: V,
  rotation: V = [0, 0, 0],
  parent?: string,
) {
  const asset = ['rock', 'hoop', 'pine'].includes(shape) ? shape : undefined
  parts[id] = { shape: asset ? 'mesh' : shape, asset, material, position, dimensions, rotation, parent }
}
const palette = {
  scarlet: '#f43a17',
  ivory: '#fff4c9',
  gold: '#ffba30',
  ink: '#172543',
  glass: '#298aaa',
  foam: '#75e6ce',
  basalt: '#46466c',
  cliff: '#8e5771',
  sand: '#ffb579',
  grass: '#299582',
  pine: '#124d56',
  leaf: '#277469',
  snow: '#fff1c9',
}
add('swift', 'sphere', 'scarlet', [0, 0, 7], [1.25, 5.6, 1.3])
function plane(id: string, shape: string, mat: string, p: V, d: V, r?: V) {
  add(id, shape, mat, p, d, r, 'swift')
}
plane('belly', 'sphere', 'ivory', [0, 0, -0.19], [1.2, 5.1, 1.12])
plane('canopy', 'sphere', 'glass', [0, 0.44, 0.51], [0.96, 2.56, 0.9])
plane('cowling', 'cylinder', 'gold', [0, 2.25, 0], [1.07, 1.07, 0.56], [90, 0, 0])
plane('nose', 'sphere', 'ink', [0, 2.57, 0], [0.72, 0.74, 0.72])
plane('fin', 'sphere', 'scarlet', [0, -2.02, 0.55], [0.16, 1.38, 1.78], [-24, 0, 0])
plane('finMark', 'box', 'ivory', [0, -2.15, 1], [0.17, 0.9, 0.19])
plane('tail', 'sphere', 'scarlet', [0, -2.04, 0.22], [3.5, 1.04, 0.16])
for (const side of [-1, 1]) {
  const tag = side === 1 ? 'R' : 'L'
  plane(
    'wing' + tag,
    'box',
    'scarlet',
    [side * 2.1, 0.28, 0],
    [4.15, 1.45, 0.21],
    [0, -side * 4, -side * 5],
  )
  plane('tip' + tag, 'sphere', 'scarlet', [side * 4.12, 0.1, 0.14], [1.28, 1.45, 0.21])
  for (let i = 0; i < 2; i++)
    plane(
      'stripe' + tag + i,
      'box',
      'ivory',
      [side * (3.2 + i * 0.46), 0.18 - i * 0.04, 0.083 + i * 0.032],
      [0.23, 1.47, 0.22],
      [0, -side * 4, -side * 5],
    )
  plane('light' + tag, 'sphere', 'gold', [side * 4.65, 0.1, 0.16], [0.19, 0.49, 0.16])
  plane('float' + tag, 'sphere', 'ivory', [side * 1.02, 0.22, -1.06], [0.42, 3.69, 0.55])
  plane('skid' + tag, 'sphere', 'ink', [side * 1.02, 0.22, -1.19], [0.4, 3.6, 0.39])
  for (let i = 0; i < 2; i++)
    plane(
      'bar' + tag + i,
      'cylinder',
      'ink',
      [side * 0.88, i * 1.42 - 0.6, -0.53],
      [0.095, 0.095, 1.1],
      [0, -side * 20, 0],
    )
}
const path = [
  [0, 7],
  [4, 7],
  [9, 9],
  [5, 12],
  [-4, 11],
  [-10, 6],
  [-5, 5],
  [6, 7],
  [12, 11],
  [4, 13],
  [-6, 8],
  [-12, 6],
  [-3, 11],
  [8, 12],
  [13, 6],
  [1, 5],
  [-10, 9],
  [0, 8],
]
const gates = path.map(([x, z], i) => {
  const id = 'ring' + i
  const size = 10 - i * 0.15
  add(id, 'hoop', 'gold', [x, 52 + 64 * i, z], [size, size, 0.34], [90, 0, 0])
  return id
})
let seed = 3729
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
for (let i = 0; i < 42; i++) {
  const side = i % 2 ? 1 : -1
  const x = side * (42 + random() * 21),
    y = i * 30 - 25
  const h = random() * 20 + 7,
    w = 29 + random() * 12
  const id = 'isle' + i
  add(id, 'rock', 'foam', [x, y, -0.7], [w + 7, 49, 3])
  add(id + 'c', 'rock', 'sand', [x, y, 0], [w + 3, 46, 6])
  add(
    id + 'a',
    'rock',
    i % 3 ? 'basalt' : 'cliff',
    [x, y, h * 0.28],
    [w, 43, h * 1.45],
    [0, 0, random() * 22],
  )
  add(id + 'b', 'rock', 'grass', [x, y, h * 0.69], [w * 0.87, 38, h * 0.72])
  for (let j = 0; j < 3; j++) {
    const px = x + (random() - 0.5) * w * 0.41,
      py = y + (random() - 0.5) * 20
    add(
      id + 't' + j,
      'pine',
      j === 1 ? 'leaf' : 'pine',
      [px, py, h * 0.96 + 2],
      [5, 5, 7 + random() * 8],
    )
  }
  if (i % 5 === 1) {
    add(id + 'tower', 'cylinder', 'ivory', [x, y, h + 5], [3.8, 3.8, 12])
    add(id + 'band', 'cylinder', 'scarlet', [x, y, h + 7], [3.9, 3.9, 3])
    add(id + 'lantern', 'cylinder', 'gold', [x, y, h + 12], [3.4, 3.4, 2])
    add(id + 'roof', 'pine', 'scarlet', [x, y, h + 14], [5.6, 5.6, 2.5])
  }
  const peak = 26 + random() * 55
  add(
    id + 'peak',
    'rock',
    'basalt',
    [side * (110 + random() * 65), y, 0],
    [122, 105, peak * 2],
    [0, 0, 30],
  )
}
const home = await mkdtemp(join(tmpdir(), 'sunskip-'))
process.env.EXPLORATIUM_HOME = home
const { openStudio, sceneSchema } = await import('../src/sdk.js')
const scene = sceneSchema.parse({
  version: 1,
  name: 'Sunskip',
  generator: 'assembly',
  parameters: {},
  parts,
  materials: Object.fromEntries(
    Object.entries(palette).map(([id, color]) => [id, { kind: 'matte', color, roughness: 0.65 }]),
  ),
  assets: {
    rock: serialize(new DodecahedronGeometry(1)),
    hoop: serialize(new TorusGeometry(5, 0.18, 8, 64)),
    pine: serialize(new CylinderGeometry(0.09, 1, 1, 7).rotateX(Math.PI / 2)),
  },
  camera: { eye: [13, -22, 16], target: [0, 0, 7], span: 11 },
  lights: { key: { position: [-10, -14, 20], size: 13, power: 3100, color: '#ffe4cd' } },
  exposure: 0.5,
  game: { mode: 'flight', player: 'swift', gates, goal: 12, speed: 20 },
})
await writeFile('examples/sunskip.json', JSON.stringify(scene) + '\n')

const studio = openStudio()
try {
  const { revision: base } = await studio.call('inspect', {})
  await studio.call('replace', { scene, base, label: 'Sunskip' })
  const { html } = await studio.call('package_game', {})
  await copyFile(html, '../Sunskip.html')
} finally {
  studio.close()
  await rm(home, { recursive: true, force: true })
}
