// Two grass colors on the top face only. All measurements are millimetres.
import { writeFile } from 'node:fs/promises'
import { compose, evaluate, glb, growFibers } from '../src/sdk.js'
import { patch } from '../src/scene.js'
import { traceImage } from '../src/tracer.js'

const { mat, add, box, light, scene } = compose('Little meadow')
const soil = mat('Soil', '#433128')
const moss = mat('Moss', '#547f3e')
const lime = mat('Tips', '#9ebb53')
const porcelain = mat('Ivory', '#f5ecda')
const clay = mat('Clay', '#bb5831')
const slate = mat('Slate', '#346579')
const dark = mat('Door', '#382b2c')
const sun = mat('Sun', '#ffbd34')
box(porcelain, [0, 0, -8], [240, 240, 4], 0)
box(clay, [0, 0, -3.5], [42, 32, 5], 1.4)
const source = box(moss, [0, 0, -0.5], [40, 30, 1], 0)
box(soil, [0, 0, -1], [40.8, 30.8, 0.6], 0.22)
add(
  {
    kind: 'extrude',
    polygon: [
      [-6, 0],
      [6, 0],
      [6, 9.4],
      [0, 13.8],
      [-6, 9.4],
    ],
    depth: 10,
    bevel: 0.16,
    creaseAngle: 38,
  },
  porcelain,
  [-4, 1, 6.9],
  [12, 13.8, 10],
  [90, 0, 0],
)
box(clay, [-0.5, 3, 13], [2.4, 2.3, 6], 0.16)
box(dark, [-0.5, 3, 16], [2.8, 2.7, 0.7], 0.14)
add('cylinder', slate, [-4, -4, 10], [2.3, 2.3, 0.5], [90, 0, 0])
add('cylinder', sun, [-4, -4.1, 10], [1.7, 1.7, 0.5], [90, 0, 0])
for (let i = 0; i < 3; i++)
  box(porcelain, [-4 + 0.9 * i, -6.2 - 3 * i, 1.1], [4.6, 2.35, 2.6], 0.5, [0, 0, 10 * i])
for (const sign of [-1, 1])
  box(slate, [-4 + sign * 3.6, 1, 12], [10.4, 13, 1.6], 0.25, [0, sign * 36, 0])
box(dark, [-4, -4, 3], [3.6, 0.45, 6], 0.2)
box(clay, [-4, -4.3, 3], [3, 0.4, 5.5], 0.15)
for (const x of [-8, 0]) box(sun, [x, -4.1, 5], [2.1, 0.45, 2.6], 0.15)
for (const [x, y, h] of [
  [9, 4, 15],
  [14, 0, 10],
  [-15, 5, 9],
]) {
  add('cylinder', soil, [x, y, 2], [1.6, 1.6, 4])
  for (let k = 0; k < 3; k++)
    add(
      'cone',
      k === 2 ? lime : moss,
      [x, y, 4 + (h * (k + 1)) / 6],
      [8 - k * 1.5, 8 - k * 1.5, h * 0.58],
    )
}
light([-38, -54, 62], 32, 5600, '#fff0d3')
light([42, -8, 30], 48, 2600, '#cceaff')
light([22, 46, 48], 30, 5300)
let project = scene([53, -96, 56], [0, 0, 4], 45)
for (const [seed, material, count] of [
  [7, moss, 8800],
  [19, lime, 3400],
] as const) {
  const { changes } = growFibers(evaluate(project), {
    source,
    material,
    count,
    name: 'grass' + seed,
    seed,
    length: 1.9,
    radius: 0.12,
    mask: { axis: [0, 0, 1], minDot: 0.95 },
    comb: [1, 0, 0],
    variation: 0.42,
    spread: 0.36,
  })
  project = patch(project, changes)
}
project.exposure = 1.45
const frame = evaluate(project)
const { png } = await traceImage(frame, {
  backend: 'cpu',
  width: 900,
  height: 720,
  samples: 128,
  sampler: 'progressive',
  denoise: true,
  toneMapping: 'filmic',
})
await writeFile('../Little meadow.png', png)
await writeFile('../Little meadow.glb', await glb(frame, { aspect: 1.25 }))
