import { home } from './isolated.js'
import { traceImage } from '../src/tracer.js'
import { measure } from '../src/render.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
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
  assert.equal(schema.parse({}).strategy, undefined)
  assert.equal(schema.safeParse({ strategy: 'invalid' }).success, false)
  for (const invalid of [
    { region: { x: 0.6, y: 0, width: 0.5, height: 1 } },
    { region: { x: 0, y: 0, width: 1, height: 0 } },
    { verify: { width: 640, height: 480, samples: 0 } },
    { verify: { width: 640, height: 480, samples: 64, alternatives: 8 } },
    { verify: { width: 640, height: 480, samples: 64, extra: 1 } },
    { verify: { width: 640, height: 4097, samples: 64 } },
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
    assert.equal(result.nativeTraces, 2)
    assert.deepEqual(
      result.candidates.map((c) => c.reusedRadiance),
      [false, true, false],
    )
    assert.deepEqual(result.candidates[0].changes, {})
    assert.ok(result.candidates[2].changes.lights)
    assert.ok(!('shadowDeficit' in result.metrics))
    assert.ok(result.score > result.candidates[0].score)
    assert.equal(result.score, Math.max(...result.candidates.map((c) => c.score)))
    const winner = result.candidates.find((c) => c.png === result.png)!
    assert.equal(winner.score, result.score)
    assert.deepEqual(winner.changes, result.changes)
    for (const c of result.candidates) {
      const shot = gallery.find((s) => c.png === join(home, 'renders', s.id, 'render.png'))!
      assert.equal(!!shot.reusedRadiance, c.reusedRadiance)
      assert.deepEqual(shot.metrics, measure(readFileSync(c.png)))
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

test('empty metering region fails before rendering', async () => {
  const { scene } = evaluate({
    ...example,
    generator: 'assembly',
    camera: { eye: [0, 0, 20], target: [0, 0, 0], span: 16 },
    parts: { block: { shape: 'box', material: 'metal', position: [0, 0, 0], dimensions: [4, 4, 2] } },
  })
  await assert.rejects(
    optimizeLighting(scene, 1, {
      strategy: 'camera-fill',
      region: { x: 0, y: 0, width: 0.2, height: 0.2 },
    }),
    /No foreground/,
  )
})

test(
  'portrait meters the face against a modeled backdrop and tries fill plus exposure',
  { skip: !process.env.TEST_RENDER },
  async (t) => {
    const store = new Store()
    t.after(() => store.close())
    const { scene, revision } = store.commit(store.get().revision, 'Unlit portrait', {
      ...example,
      generator: 'assembly',
      camera: { eye: [0, 0, 20], target: [0, 0, 0], span: 16 },
      materials: {
        skin: { kind: 'matte', color: '#ae7357', roughness: 0.8 },
        white: { kind: 'matte', color: '#ffffff', roughness: 1 },
      },
      parts: {
        head: { shape: 'sphere', material: 'skin', position: [0, 2, 0], dimensions: [8, 8, 6] },
        backdrop: { shape: 'box', material: 'white', position: [0, 0, -5], dimensions: [24, 24, 1] },
      },
      environment: { strength: 0 },
      exposure: 0,
      lights: { fill: { ...example.lights.key, power: 0 } },
    })
    const original = structuredClone(scene)
    const result = await optimizeLighting(scene, revision, {
      strategy: 'camera-fill',
      region: { x: 0.375, y: 0.25, width: 0.25, height: 0.25 },
      width: 64,
      height: 64,
      samples: 4,
      budget: 5,
      backend: 'cpu',
      toneMapping: 'filmic',
      denoise: true,
      adaptive: true,
    })
    assert.deepEqual(store.get(), { scene: original, revision })
    assert.deepEqual(scene, original)
    assert.equal(result.candidates.length, 5)
    const [baseline, filled, corrected, exposureOnly, balanced] = result.candidates
    assert.equal(result.nativeTraces, 3)
    assert.ok(result.candidates.every((c) => c.backend === 'cpu'))
    assert.deepEqual(
      result.candidates.map((c) => c.reusedRadiance),
      [false, false, true, true, false],
    )
    for (const c of [corrected, exposureOnly]) {
      const fresh = await traceImage(evaluate(patch(scene, c.changes)), result.settings)
      assert.deepEqual(readFileSync(c.png), fresh.png)
    }
    assert.equal(baseline.metrics.shadowDeficit, 1)
    assert.ok(result.score > baseline.score)
    assert.ok(result.metrics.shadowDeficit! < 1)
    assert.ok(filled.changes.lights?.cameraFill1)
    assert.ok(corrected.changes.exposure)
    assert.deepEqual(corrected.changes.lights, filled.changes.lights)
    assert.equal(exposureOnly.changes.lights, undefined)
    assert.equal(exposureOnly.changes.exposure, 3)
    const initialPower = filled.changes.lights.cameraFill1.power!
    const balancedPower = balanced.changes.lights!.cameraFill1.power!
    assert.ok([0.5, 2].includes(balancedPower / initialPower))
    const winner = evaluate(patch(scene, patchSchema.parse(result.changes))).scene
    assert.deepEqual(winner.lights.fill, scene.lights.fill)
    assert.ok(winner.lights.cameraFill1.power > 0)
    const { data } = PNG.sync.read(readFileSync(result.png))
    let sum = 0
    for (let y = 16; y < 32; y++)
      for (let x = 24; x < 40; x++) {
        const i = 4 * (y * 64 + x)
        sum += data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722
      }
    assert.equal(result.metrics.meanLuma, sum / (16 * 16))
    for (const candidate of result.candidates) {
      assert.equal(candidate.metrics.pixels, 16 * 16)
      const shot = JSON.parse(readFileSync(join(dirname(candidate.png), 'shot.json'), 'utf8'))
      assert.equal(shot.toneMapping, 'filmic')
      assert.equal(shot.denoise, true)
      assert.equal(shot.adaptive, true)
    }
  },
)

test(
  'camera fill applies to a lamp and a ring without a custom metering region',
  { skip: !process.env.TEST_RENDER },
  async (t) => {
    const { openStudio } = await import('../src/sdk.js')
    const studio = openStudio()
    t.after(() => studio.close())
    for (const name of ['assembly', 'allegra']) {
      const scene = JSON.parse(
        readFileSync(new URL('../examples/' + name + '.json', import.meta.url), 'utf8'),
      )
      const { revision } = await studio.call('replace', {
        base: (await studio.call('inspect', {})).revision,
        label: name,
        scene,
      })
      const quality = { toneMapping: 'filmic', denoise: true, adaptive: true } as const
      const result = await studio.call('optimize_lighting', {
        revision,
        ...quality,
        strategy: 'camera-fill',
        width: 96,
        height: 96,
        budget: 3,
      })
      assert.ok(result.candidates[1].changes.lights)
      assert.ok(result.score >= result.candidates[0].score)
      const final = await studio.call('render', {
        revision,
        ...quality,
        width: 96,
        height: 96,
        samples: 64,
        changes: result.changes,
      })
      assert.ok(final.sampling.maximum <= 64 && final.sampling.minimum >= 48)
      assert.ok(final.metrics.meanLuma > 0 && final.metrics.meanLuma < 255)
      assert.equal((await studio.call('inspect', {})).revision, revision)
    }
  },
)

test(
  'studio meters each new rig in one trace and all patches replay with the saved exposure',
  { skip: !process.env.TEST_RENDER },
  async () => {
    const { scene } = evaluate(example)
    scene.lights.studioKey = structuredClone(scene.lights.key)
    scene.lights.studioKey.power = 0
    const original = structuredClone(scene)
    const settings = {
      backend: 'cpu',
      budget: 8,
      width: 96,
      height: 64,
      samples: 4,
      denoise: true,
      toneMapping: 'filmic',
      sampler: 'progressive',
    } as const
    const result = await optimizeLighting(scene, 1, { ...settings, strategy: 'studio' })
    assert.deepEqual(scene, original)
    assert.equal(result.candidates.length, 8)
    assert.equal(result.nativeTraces, 7)
    assert.equal(result.candidates[1].reusedRadiance, true)
    assert.equal(result.score, Math.max(...result.candidates.map((c) => c.score)))
    for (const c of result.candidates.slice(2)) {
      const model = evaluate(patch(scene, patchSchema.parse(c.changes)))
      assert.deepEqual(model.scene.lights.studioKey, original.lights.studioKey)
      for (const id of ['studioKey1', 'studioFill', 'studioRim']) {
        assert.deepEqual(model.scene.lights[id].target, scene.camera.target)
        assert.ok(model.scene.lights[id].power > 0)
      }
      const shot = JSON.parse(readFileSync(join(dirname(c.png), 'shot.json'), 'utf8'))
      assert.deepEqual(shot.scene, model.scene)
      assert.equal(c.reusedRadiance, false)
      assert.ok(c.metrics.shadowDeficit !== undefined)
    }
    const selected = evaluate(patch(scene, patchSchema.parse(result.changes)))
    assert.deepEqual((await traceImage(selected, settings)).png, readFileSync(result.png))
  },
)

test(
  'final lighting uses fresh pixel masks, preserves preview patches and shares exposure traces',
  { skip: !process.env.TEST_RENDER },
  async () => {
    const scene = evaluate(example).scene
    const original = structuredClone(scene)
    const settings = {
      strategy: 'studio',
      budget: 6,
      width: 96,
      height: 64,
      samples: 2,
      backend: 'cpu',
      toneMapping: 'filmic',
      denoise: true,
      sampler: 'progressive',
      sampleSeed: 13,
    } as const
    const verify = { width: 192, height: 128, samples: 8, alternatives: 2 }
    const result = await optimizeLighting(scene, 2, { ...settings, verify })
    const check = result.verification!
    assert.deepEqual(scene, original)
    assert.equal(check.candidates.length, 4)
    assert.equal(check.nativeTraces, 3)
    assert.equal(result.nativeTraces, 8)
    assert.deepEqual(
      check.candidates.map((c) => c.reusedRadiance),
      [false, true, false, false],
    )
    assert.equal(result.score, Math.max(...check.candidates.map((c) => c.score)))
    assert.equal(result.png, check.candidates.find((c) => c.previewIndex === check.winner)!.png)
    assert.equal(
      result.candidates[check.previewWinner].score,
      Math.max(...result.candidates.map((c) => c.score)),
    )
    assert.deepEqual(result.changes, result.candidates[check.winner].changes)
    for (const c of check.candidates) {
      const preview = result.candidates[c.previewIndex]
      assert.notEqual(c.png, preview.png)
      assert.ok(c.metrics.pixels > 3 * preview.metrics.pixels)
      const shot = JSON.parse(readFileSync(join(dirname(c.png), 'shot.json'), 'utf8'))
      assert.deepEqual(shot.scene, evaluate(patch(scene, patchSchema.parse(preview.changes))).scene)
      assert.deepEqual([shot.width, shot.height, shot.samples], [192, 128, 8])
    }
    const final = evaluate(patch(scene, patchSchema.parse(result.changes)))
    assert.deepEqual((await traceImage(final, { ...settings, ...verify })).png, readFileSync(result.png))
  },
)
test(
  'equal quality verification reuses previews and a one-preview budget never adds a rig',
  { skip: !process.env.TEST_RENDER },
  async () => {
    const scene = evaluate(example).scene
    const size = { width: 96, height: 64, samples: 2 }
    const result = await optimizeLighting(scene, 3, { ...size, budget: 1, backend: 'cpu', verify: size })
    assert.equal(result.nativeTraces, 1)
    assert.equal(result.verification!.nativeTraces, 0)
    assert.equal(result.verification!.candidates.length, 1)
    assert.equal(result.png, result.candidates[0].png)
    assert.deepEqual(result.changes, {})
  },
)

test(
  'winner-only lighting keeps the complete winning edit and gallery references',
  { skip: !process.env.TEST_RENDER },
  async (t) => {
    const { openStudio } = await import('../src/sdk.js')
    const studio = openStudio()
    t.after(() => studio.close())
    const opts = {
      strategy: 'studio',
      width: 96,
      height: 64,
      samples: 4,
      backend: 'cpu',
      budget: 5,
      verify: { width: 192, height: 128, samples: 8 },
    } as const
    const full = await studio.call('optimize_lighting', opts)
    const compact = await studio.call('optimize_lighting', { ...opts, winnerOnly: true })
    assert.equal(compact.verified, full.verification!.candidates.length)
    assert.equal(compact.previews, full.candidates.length)
    assert.equal('candidates' in compact, false)
    assert.equal('settings' in compact, false)
    assert.equal('verification' in compact, false)
    assert.deepEqual(compact.changes, full.changes)
    assert.equal(compact.score, full.score)
    assert.deepEqual(readFileSync(compact.png), readFileSync(full.png))
    assert.ok((await shots(compact.revision)).some((s) => s.id === compact.renderId))
    const preview = await studio.call('optimize_lighting', {
      width: 64,
      height: 64,
      samples: 1,
      budget: 1,
      winnerOnly: true,
    })
    assert.equal(preview.verified, 0)
    assert.equal(preview.previews, 1)
    assert.deepEqual(preview.changes, {})
  },
)
