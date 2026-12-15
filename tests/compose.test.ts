import { home } from './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { compose, evaluate } from '../src/sdk.js'
import { worldMesh } from '../src/world-geometry.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'

test('compact authoring preserves world paths, box limits and portable snapshots', () => {
  const { mat, add, tube, box, light, scene } = compose('Assembly')
  mat('teal', '#008899')
  assert.throws(() => mat('teal', '#123456'), /Duplicate/)
  const pin = tube(
    'teal',
    [
      [5, 6, 8],
      [5, 6, 9],
    ],
    [0.1, 0.2],
  )
  const tag = box('teal', [0, 1, 2], [0.243, 0.023, 0.171], 0.015)
  light([0, -8, 6], 3, 320)
  const snapshot = scene([0, -12, 4], [0, 0, 2], 15)
  const { model } = evaluate(JSON.parse(JSON.stringify(snapshot)))
  const { points } = worldMesh(model, pin)
  assert.deepEqual(points[0].toArray(), [5, 6, 8])
  assert.deepEqual(points.at(-1)!.toArray(), [5, 6, 9])
  const shape = snapshot.shapes![tag]
  assert.ok(shape.kind === 'roundedBox' && shape.radius < 0.0115)
  assert.deepEqual(snapshot.lights.light0.target, [0, 0, 2])
  add('sphere', 'teal', [1, 0, 0], [1, 1, 1])
  assert.equal(Object.keys(snapshot.parts!).length, 2)
})
test(
  'compact author saves a scene and native PNG without a studio revision',
  { skip: !process.env.TEST_RENDER },
  async () => {
    const { mat, add, light, save } = compose('Ball')
    add('sphere', mat('grey', '#ababab'), [0, 0, 0], [1, 1, 1])
    light([0, -5, 4], 4, 300)
    await save([0, -5, 1], [0, 0, 0], 2, { backend: 'cpu', samples: 4, width: 96, height: 72 }, home)
    assert.equal(PNG.sync.read(readFileSync(join(home, 'result.png'))).width, 96)
    assert.equal(evaluate(JSON.parse(readFileSync(join(home, 'scene.json'), 'utf8'))).scene.name, 'Ball')
  },
)

test('skin preserves world placement and compact branches as editable strokes', () => {
  const { mat, skin, scene } = compose('Branch')
  mat('clay', '#cc8866')
  assert.throws(() => skin('clay', [[]]), /Empty skin path/)
  const key = skin(
    'clay',
    [
      [
        [5, 6, 8, 0.5],
        [5, 6, 9, 0.4],
        [5, 6, 10, 0.3],
      ],
      [
        [5, 6, 9, 0.4],
        [6, 6, 10, 0.3],
      ],
      [[6, 6, 10, 0.35]],
    ],
    0.1,
    32,
  )
  const snapshot = scene([0, -12, 4], [5, 6, 9], 6)
  const shape = snapshot.shapes![key]
  assert.ok(shape.kind === 'blend')
  assert.equal(shape.strokes.length, 4)
  assert.equal(shape.strokes[1].radius, 0.4)
  assert.deepEqual(shape.strokes[3].start, shape.strokes[3].end)
  const { points } = worldMesh(evaluate(JSON.parse(JSON.stringify(snapshot))).model, key)
  assert.ok(Math.abs(Math.min(...points.map((p) => p.z)) - 7.5) < 0.03)
  assert.ok(Math.abs(Math.max(...points.map((p) => p.x)) - 6.35) < 0.03)
})

test('material labels generate collision-checked IDs and zero fillets keep sharp edges', () => {
  const { mat, box, scene } = compose('Plaque')
  const key = mat('  Dark  oak ', '#422200')
  assert.equal(key, 'Dark_oak')
  assert.throws(() => mat('Dark_oak', '#000000'), /Duplicate/)
  assert.throws(() => mat('wood/oak', '#000000'))
  assert.throws(() => box(key, [0, 0, 0], [5, 5, 1], -1))
  const board = box(key, [0, 0, 0], [5, 5, 1], 0)
  const snapshot = scene([0, -12, 4], [0, 0, 0], 8)
  assert.equal(snapshot.parts![board].shape, 'box')
  assert.equal(snapshot.parts![board].material, key)
  assert.doesNotThrow(() => evaluate(snapshot))
})

test(
  'metered exposure carries across catalog variants without a second search',
  { skip: !process.env.TEST_RENDER },
  async () => {
    const { mat, add, light, save } = compose('Catalog')
    add('sphere', mat('blue', '#135568'), [0, 0, 0], [1, 1, 1])
    light([0, -4, 2], 3, 250)
    const options = { backend: 'cpu', width: 96, height: 72, samples: 4 } as const
    const measured = await save(
      [0, -5, 1],
      [0, 0, 0],
      2,
      { ...options, autoExposure: { targetLuma: 190 } },
      home,
    )
    assert.ok(measured.metrics && measured.baseline)
    const image = readFileSync(join(home, 'result.png'))
    const fixed = await save([0, -5, 1], [0, 0, 0], 2, { ...options, exposure: measured.exposure }, home)
    assert.equal(fixed.exposure, measured.exposure)
    assert.deepEqual(readFileSync(join(home, 'result.png')), image)
    await assert.rejects(
      save([0, -5, 1], [0, 0, 0], 2, { exposure: 0, autoExposure: true }, home),
      /either fixed exposure/,
    )
    await assert.rejects(save([0, -5, 1], [0, 0, 0], 2, { exposure: 9 }, home), /8/)
  },
)
