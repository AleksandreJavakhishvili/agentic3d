import { home } from './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { PNG } from 'pngjs'
import { evaluate, patch } from '../src/scene.js'
import { patchSchema } from '../src/schema.js'
import example from '../examples/allegra.json' with { type: 'json' }

import { lightingShape, optimizeLighting } from '../src/lighting.js'
import { Store } from '../src/store.js'
import { shots } from '../src/gallery.js'
test('bounded lighting options compose with revision', async () => {
  assert.ok(!('revision' in lightingShape))
  const schema = z.strictObject({ revision: z.int().positive().optional(), ...lightingShape })
  assert.equal(schema.parse({ revision: 1 }).budget, 5)
  for (const invalid of [
    { budget: 0 },
    { budget: 9 },
    { budget: 2.5 },
    { samples: 33 },
    { width: 641 },
    { height: 0 },
    { maxClipping: 2 },
    { minContrast: -1 },
    { targetLuma: 256 },
  ]) {
    assert.equal(schema.safeParse(invalid).success, false)
    await assert.rejects(optimizeLighting(evaluate(example).scene, 1, invalid), z.ZodError)
  }
})

test('off-camera geometry fails before rendering', async () => {
  const { scene } = evaluate(example)
  scene.camera.eye = [100, 100, 50]
  scene.camera.target = [100, 100, 0]
  await assert.rejects(optimizeLighting(scene, 1, {}), /No foreground/)
  assert.deepEqual(await shots(1), [])
})

test(
  'Native renderer measures temporary candidates and returns the winning edit',
  { skip: !process.env.TEST_RENDER },
  async (t) => {
    const store = new Store()
    t.after(() => store.close())
    const { scene, revision } = store.edit(1, 'Dark baseline', { exposure: -5 })
    const original = structuredClone(scene)
    const result = await optimizeLighting(scene, revision, {
      budget: 3,
      width: 96,
      height: 72,
      samples: 2,
    })
    assert.deepEqual(scene, original)
    assert.deepEqual(store.get(), { revision, scene: original })
    const gallery = await shots(revision)
    assert.equal(gallery.length, 3)
    assert.equal(result.candidates.length, 3)
    assert.deepEqual(result.candidates[0].changes, {})
    assert.ok(result.candidates[2].changes.lights)
    assert.ok(result.score > result.candidates[0].score)
    assert.equal(result.score, Math.max(...result.candidates.map((c) => c.score)))
    const winner = result.candidates.find((c) => c.png === result.png)!
    assert.equal(winner.score, result.score)
    assert.deepEqual(winner.changes, result.changes)
    for (const c of result.candidates) {
      const shot = gallery.find((s) => c.png === join(home, 'renders', s.id, 'render.png'))!
      assert.deepEqual(shot.scene, evaluate(patch(scene, patchSchema.parse(c.changes))).scene)
      const { width, height } = PNG.sync.read(readFileSync(c.png))
      assert.ok(c.metrics.pixels > 0 && c.metrics.pixels < width * height)
      assert.ok(c.metrics.contrast > 0)
      assert.ok(c.metrics.clipping >= 0 && c.metrics.clipping <= 1)
    }
  },
)

test(
  'one-render budget measures only the projected box',
  { skip: !process.env.TEST_RENDER },
  async () => {
    const { scene } = evaluate({
      ...example,
      generator: 'assembly',
      camera: { eye: [0, 0, 20], target: [0, 0, 0], span: 16 },
      parts: { block: { shape: 'box', material: 'metal', position: [2, 0, 0], dimensions: [8, 4, 2] } },
      lights: {},
    })
    const result = await optimizeLighting(scene, 1, { budget: 1, width: 64, height: 64, samples: 1 })
    assert.equal(result.candidates.length, 1)
    assert.deepEqual(result.changes, {})
    assert.equal(result.metrics.pixels, 32 * 16)
    const { data } = PNG.sync.read(readFileSync(result.png))
    let sum = 0
    for (let y = 24; y < 40; y++)
      for (let x = 24; x < 56; x++) {
        const i = 4 * (y * 64 + x)
        sum += data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722
      }
    assert.equal(result.metrics.meanLuma, sum / (32 * 16))
  },
)
