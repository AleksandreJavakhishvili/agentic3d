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
