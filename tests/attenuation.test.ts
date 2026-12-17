import assert from 'node:assert/strict'
import { test } from 'node:test'
import wedges from '../examples/mesh.json' with { type: 'json' }
import { evaluate } from '../src/scene.js'
import { patchSchema, sceneSchema } from '../src/schema.js'
import { encodeFrame } from '../src/tracer.js'

const glass = { ...wedges.materials.clay, kind: 'glass', dispersion: 0.0625 }
const scene = (clay: object) => ({ ...wedges, materials: { ...wedges.materials, clay } })

test('glass attenuation distance accepts 0.001 through 1,000,000 mm inclusive', () => {
  for (const attenuationDistance of [0.001, 1_000_000]) {
    const parsed = sceneSchema.parse(scene({ ...glass, attenuationDistance }))
    assert.equal(parsed.materials.clay.attenuationDistance, attenuationDistance)
  }
  for (const attenuationDistance of [0, 0.0009, 1_000_001, null, '10']) {
    assert.equal(sceneSchema.safeParse(scene({ ...glass, attenuationDistance })).success, false)
  }
})

test('only glass accepts attenuation distance, including explicit material changes', () => {
  for (const kind of ['metal', 'matte']) {
    const clay = { ...glass, kind, attenuationDistance: 10 }
    assert.equal(sceneSchema.safeParse(scene(clay)).success, false)
    assert.equal(patchSchema.safeParse({ materials: { clay } }).success, false)
  }
  patchSchema.parse({ materials: { clay: { attenuationDistance: 10 } } })
})

test('CPU frame stores attenuation distance immediately after dispersion, defaulting to zero', () => {
  const options = { backend: 'cpu', width: 96, height: 72, samples: 1 } as const
  const expected = encodeFrame(evaluate(scene(glass)), options)
  const firstMaterial = 24 + 64 + 96 * expected.readUInt32LE(0)
  assert.equal(expected.readFloatLE(firstMaterial + 24), glass.dispersion)
  assert.equal(expected.readFloatLE(firstMaterial + 28), 0)
  expected.writeFloatLE(12.5, firstMaterial + 28)
  const frame = evaluate(scene({ ...glass, attenuationDistance: 12.5 }))
  assert.deepEqual(encodeFrame(frame, options), expected)
})
