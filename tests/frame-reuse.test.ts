import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sampleScene } from '../src/animation.js'
import { evaluate, frameSampler, patch } from '../src/scene.js'
import { motionFrames } from '../src/motion.js'
import { optimizeLighting } from '../src/lighting.js'
import { traceImage } from '../src/tracer.js'
import { readFileSync } from 'node:fs'
import tea from '../examples/subdivision.json' with { type: 'json' }
import ring from '../examples/allegra.json' with { type: 'json' }
import resonance from '../examples/resonance.json' with { type: 'json' }
import type { Frame } from '../src/types.js'

const animation = {
  duration: 1,
  tracks: [
    {
      target: 'parts.lid.rotation',
      keys: [
        { time: 0, value: [0, 0, 0] },
        { time: 1, value: [0, 0, 75] },
      ],
    },
    {
      target: 'exposure',
      keys: [
        { time: 0, value: 0 },
        { time: 1, value: 1 },
      ],
    },
  ],
}
test('subdivided geometry is prepared once per stream with independent animated poses', async () => {
  const { scene } = evaluate({ ...tea, animation })
  const stream = motionFrames(scene, [0, 0.5, 1])
  const frames: Frame[] = []
  for await (const frame of stream) frames.push(frame)
  const [a, b, c] = frames
  assert.equal(a.model.meshes, b.model.meshes)
  assert.equal(b.model.meshes, c.model.meshes)
  assert.equal(a.scene.assets, c.scene.assets)
  assert.notEqual(a.scene.assets, scene.assets)
  assert.deepEqual(b, evaluate(sampleScene(scene, 0.5)))
  assert.equal(b.scene.exposure, 0.5)
  assert.notDeepEqual(a.model.objects.lid.matrix, c.model.objects.lid.matrix)
  a.model.objects.cup.matrix[0] = 999
  a.scene.parts!.lid.rotation![0] = 999
  assert.notEqual(b.model.objects.cup.matrix[0], 999)
  assert.equal(c.scene.parts!.lid.rotation![0], 0)
  assert.deepEqual(a.scene.animation!.tracks[0].keys[0].value, [0, 0, 0])
  assert.deepEqual(scene.animation!.tracks[0].keys[0].value, [0, 0, 0])
})
test('cached frame placement matches full evaluation for prefabs, spring links and generated jewelry', () => {
  const stage = { duration: 1, tracks: animation.tracks.slice(1) }
  for (const input of [resonance, { ...ring, animation: stage }]) {
    const frame = evaluate(input),
      sample = frameSampler(frame)
    for (const t of [0, 0.35, 1]) {
      const actual = sample(t)
      const reference = evaluate(sampleScene(frame.scene, t))
      assert.deepEqual(actual.model.objects, reference.model.objects)
      assert.deepEqual(actual.scene, reference.scene)
      assert.equal(actual.model.meshes, frame.model.meshes)
    }
  }
})
test('animated lights cannot cross their target even when no object moves', () => {
  const target = [0, 0, 0]
  const frame = evaluate({
    ...tea,
    animation: {
      duration: 1,
      tracks: [{ target: 'lights.key.position', keys: [{ time: 0, value: target }] }],
    },
  })
  assert.throws(() => frameSampler(frame)(0), /Light and target/)
})
test(
  'relit candidates match independently rebuilt PNGs',
  { skip: !process.env.TEST_RENDER },
  async () => {
    const { scene } = evaluate({ ...tea, subdivision: { lid: { levels: 1 } } })
    const settings = { width: 96, height: 96, samples: 2, backend: 'cpu' as const }
    const result = await optimizeLighting(scene, 1, { ...settings, budget: 4, strategy: 'camera-fill' })
    for (const c of result.candidates) {
      const reference = await traceImage(evaluate(patch(scene, c.changes)), settings)
      assert.deepEqual(readFileSync(c.png), reference.png)
    }
  },
)
