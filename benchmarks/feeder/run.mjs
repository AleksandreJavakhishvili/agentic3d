import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { animateChains, evaluate, fitExcursion, glb, compareGlbMotion } from '../../src/sdk.js'
import { pairedPlayer } from '../paired-player.mjs'
const file = (name) => fileURLToPath(new URL(name, import.meta.url))
const parts = {}
function box(id, material, position, dimensions, parent) {
  parts[id] = { shape: 'box', material, position, dimensions, ...(parent && { parent }) }
}
function pin(id, material, position, d, w, parent, tilt = 90) {
  parts[id] = {
    shape: 'cylinder',
    position,
    dimensions: [d, d, w],
    material,
    rotation: [tilt, 0, 0],
    ...(parent && { parent }),
  }
}
box('bed', 'ink', [0, 0, 12], [360, 95, 18])
for (const sign of [-1, 1]) {
  const side = sign < 0 ? 'front' : 'back'
  box(side + 'Rail', 'steel', [0, sign * 26, 26], [338, 12, 10])
  box(side + 'Stripe', 'brass', [0, sign * 48, 14], [340, 2, 3])
  for (const x of [-155, 155])
    box(side + (x < 0 ? 'Left' : 'Right'), 'rubber', [x, sign * 31, 3], [32, 28, 6])
}
for (let i = 0; i < 25; i++)
  box('tick' + i, 'ivory', [-18 + i * 7, -42, 21.5], [1, i % 5 === 0 ? 9 : 5, 1])
box('stand', 'ink', [-120, 0, 43], [50, 68, 44])
box('carriage', 'orange', [145, 0, 43], [48, 76, 24])
box('bearing', 'ink', [0, 0, 17], [28, 28, 12], 'carriage')
box('pointer', 'ivory', [0, -40, -4], [3, 5, 14], 'carriage')
box('beam', 'orange', [-47.5, 0, 68], [145, 15, 23])
box('rod', 'steel', [90, 0, 68], [130, 12, 14])
for (const [id, x] of [
  ['pivot', -120],
  ['hinge', 25],
  ['slider', 145],
]) {
  pin(
    id,
    'ink',
    id === 'slider' ? [0, 0, 25] : [x, 0, 68],
    39,
    25,
    id === 'slider' ? 'carriage' : undefined,
  )
  for (const sign of [-1, 1]) {
    const side = sign < 0 ? 'Near' : 'Far'
    // Parent pins rotate 90 degrees about X.
    pin(id + side, 'brass', [0, 0, sign * 14], 30, 4, id, 0)
    pin(id + side + 'Cap', 'steel', [0, 0, sign * 17], 15, 4, id, 0)
  }
}
const fps = 24
const scene = evaluate({
  version: 1,
  name: 'Indexing feeder',
  generator: 'assembly',
  parameters: {},
  parts,
  materials: Object.fromEntries(
    Object.entries({
      ink: '#17314a',
      orange: '#e36129',
      steel: '#b7cdda',
      brass: '#ebb75a',
      ivory: '#fff3cd',
      rubber: '#20262c',
    }).map(([id, color]) => [
      id,
      { color, kind: ['brass', 'steel'].includes(id) ? 'metal' : 'matte', roughness: 0.32 },
    ]),
  ),
  camera: { eye: [250, -750, 360], target: [0, 0, 85], span: 410 },
  lights: {},
  exposure: 0,
  interchange: { metalFactor: 0.55 },
  animation: {
    duration: 2,
    loop: true,
    tracks: [
      {
        target: 'parts.carriage.position',
        interpolation: 'linear',
        keys: Array.from({ length: 2 * fps + 1 }, (_, i) => ({
          time: i / fps,
          value: [145 - 110 * Math.sin((Math.PI * (i % fps)) / fps) ** 2, 0, 43],
        })),
      },
    ],
  },
}).scene
const solve = [{ parts: ['pivot', 'beam', 'hinge', 'rod', 'slider'], bend: [0, 0, 1] }]
const geometry = {
  bends: [{ joints: ['pivot', 'hinge', 'slider'], direction: [0, 0, 1], minMm: 30 }],
  planted: ['stand', 'bed', 'pivot'],
  loop: Object.keys(parts),
  toleranceMm: 0.5,
}
const initial = await animateChains(scene, { chains: solve, fps, ...geometry })
assert(initial.passed, JSON.stringify(initial.audit.results.filter((r) => r.failures)))
const source = { ...scene, ...initial.changes }
writeFileSync(file('source.json'), JSON.stringify(source) + '\n')
const before = await glb(evaluate(source), { motion: { fps }, shot: false })
const compare = {
  checks: [
    { objects: Object.keys(parts), end: 1 },
    { objects: ['carriage', 'pointer', 'slider'], start: 1, gain: 0.6 },
    { objects: ['carriage'], mode: 'basis' },
  ],
}
const input = {
  object: 'pointer',
  axis: 'x',
  controls: ['parts.carriage.position'],
  reference: { start: 0, end: 1 },
  window: { start: 1, end: 2 },
  ratio: 0.6,
  fade: 0,
  smooth: true,
  motion: { fps: 72 },
  geometry,
  solve,
  compare,
  maxAttempts: 2,
}
const fit = await fitExcursion(source, input)
assert(fit.changes, JSON.stringify(fit.trials).slice(0, 500))
const after = await glb(evaluate({ ...source, ...fit.changes }), fit.options)
const result = await compareGlbMotion(before, after, compare)
assert.deepEqual(result, fit.trials.at(-1).comparison)
const wrong = await compareGlbMotion(before, after, { checks: [{ objects: ['pointer'], start: 1 }] })
assert(!wrong.passed && Math.abs(wrong.results[0].maxErrorMm - 44) < 0.001)
console.log(result.sampleCount, Math.max(...result.results.map((r) => r.maxErrorMm)), wrong.results)
writeFileSync(file('original.glb'), before)
writeFileSync(file('short.glb'), after)
writeFileSync(file('scores.json'), JSON.stringify({ result, wrong }, null, 2) + '\n')
if (!process.argv.includes('--no-movie'))
  await pairedPlayer({
    labels: ['110 mm stroke', '66 mm stroke'],
    data: [before, after].map((b) => b.toString('base64')),
    half: 0.218,
    center: 0.097,
    cameraX: 0.24,
    still: 36,
    preview: file('preview.png'),
    movie: file('playback.mp4'),
  })
