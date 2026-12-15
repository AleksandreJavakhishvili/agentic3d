import { home } from './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compose, evaluate, traceMetered, traceExposureStudy, openStudio } from '../src/sdk.js'
import { shots } from '../src/gallery.js'
import { traceImage } from '../src/tracer.js'
import { rigidWasmFile } from '../src/portable/files.js'
import { meterMask, silhouette } from '../src/metering.js'
import { optimizeLighting } from '../src/lighting.js'

function stage(reverse = false) {
  const { mat, add, scene, light, save } = compose('Meter test')
  const color = mat('clay', '#cccccc')
  const back = () => add('box', color, [0, 1, 0], [4, 0.2, 4])
  const front = () => add('box', color, [0, -1, 0], [2, 0.2, 2])
  const [wall, subject] = reverse ? [front(), back()].reverse() : [back(), front()]
  light([0, -5, 0], 3, 3)
  const eye: [number, number, number] = [0, -6, 0],
    target: [number, number, number] = [0, 0, 0]
  const frame = evaluate(scene(eye, target, 4))
  return { frame, wall, subject, eye, target, save }
}
test('object metering intersects the crop with frontmost geometry independent of drawing order', () => {
  for (const reverse of [true, false]) {
    const { frame, wall, subject } = stage(reverse)
    const count = (objects: string[]) =>
      silhouette(frame, 64, 64, { objects }).reduce((a, b) => a + b, 0)
    assert.throws(() => silhouette(frame, 100000, 100000, {}), /metering dimensions/)
    assert.equal(count([subject]), 1024)
    assert.equal(count([wall]), 3072)
    assert.equal(count([wall, subject]), 4096)
    assert.throws(() => count(['unknown']), /Unknown metering object/)
    assert.throws(
      () =>
        silhouette(frame, 64, 64, {
          objects: [wall],
          region: { x: 0.3, y: 0.3, width: 0.4, height: 0.4 },
        }),
      /No foreground/,
    )
  }
})
test(
  'automatic exposure reproduces the saved scene and agrees with the gallery search',
  { skip: !process.env.TEST_RENDER },
  async () => {
    const { frame, subject, eye, target, save } = stage()
    const options = {
      width: 192,
      height: 192,
      samples: 4,
      backend: 'cpu',
      toneMapping: 'filmic',
      denoise: true,
      sampler: 'progressive',
    } as const
    const meter = { objects: [subject], targetLuma: 140 }
    const original = structuredClone(frame.scene)
    const shot = await traceMetered(frame, options, meter)
    assert.deepEqual(frame.scene, original)
    assert.ok(shot.exposure > 0)
    assert.ok(Math.abs(shot.metrics.meanLuma - 140) < Math.abs(shot.baseline.meanLuma - 140))
    const result = await optimizeLighting(original, 47, { ...options, ...meter, strategy: 'exposure' })
    assert.equal(result.nativeTraces, 1)
    assert.equal(result.candidates.length, 2)
    assert.equal(result.changes.exposure, shot.exposure)
    assert.deepEqual(readFileSync(result.png), shot.png)
    const written = await save(eye, target, 4, { ...options, autoExposure: meter }, home)
    const snapshot = evaluate(JSON.parse(readFileSync(join(home, 'scene.json'), 'utf8')))
    assert.equal(written.exposure, snapshot.scene.exposure)
    assert.deepEqual((await traceImage(snapshot, options)).png, readFileSync(join(home, 'result.png')))
    assert.deepEqual(readFileSync(join(home, 'result.png')), shot.png)
  },
)

test('auto metering excludes one dominant backdrop, retaining every visible subject pixel', () => {
  const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
  for (const reverse of [true, false]) {
    const { frame, wall, subject } = stage(reverse)
    for (const [width, height] of [
      [64, 64],
      [67, 71],
    ]) {
      for (const region of [undefined, { x: 0.2, y: 0.3, width: 0.6, height: 0.4 }]) {
        const explicit = silhouette(frame, width, height, { objects: [subject], region })
        for (const module of [undefined, wasm]) {
          const auto = meterMask(frame, width, height, { objects: 'auto', region }, module)
          assert.equal(auto.excludedBackdrop, wall)
          assert.deepEqual(auto.mask, explicit)
        }
      }
    }
    delete frame.model.objects[subject]
    const only = meterMask(frame, 65, 65, { objects: 'auto' })
    assert.equal(only.excludedBackdrop, null)
    assert.equal(
      only.mask.reduce((a, b) => a + b, 0),
      65 * 65,
    )
  }
})
test('large centered object against open borders remains a subject', () => {
  const { frame, wall, subject } = stage()
  frame.scene.parts![wall].dimensions = [3.6, 0.2, 3.6]
  const centered = evaluate(frame.scene)
  const all = meterMask(centered, 100, 100, { objects: 'auto' })
  assert.equal(all.excludedBackdrop, null)
  assert.equal(
    all.mask.reduce((a, b) => a + b, 0),
    8100,
  )
  frame.scene.parts![wall].dimensions = [4, 0.2, 4]
  frame.scene.parts![subject].dimensions = [0.1, 0.2, 0.1]
  const tiny = meterMask(evaluate(frame.scene), 100, 100, { objects: 'auto' })
  assert.equal(tiny.excludedBackdrop, null)
})
test(
  'automatic subject metering survives preview and final verification',
  { skip: !process.env.TEST_RENDER },
  async () => {
    const { frame, wall, subject } = stage()
    const options = {
      width: 96,
      height: 96,
      samples: 2,
      backend: 'cpu',
      strategy: 'exposure',
      verify: { width: 129, height: 129, samples: 3 },
    } as const
    const auto = await optimizeLighting(frame.scene, 12, { ...options, objects: 'auto' })
    const explicit = await optimizeLighting(frame.scene, 13, { ...options, objects: [subject] })
    assert.equal(auto.excludedBackdrop, wall)
    assert.deepEqual(auto.changes, explicit.changes)
    assert.deepEqual(auto.metrics, explicit.metrics)
    assert.deepEqual(readFileSync(auto.png), readFileSync(explicit.png))
  },
)

test('multi-meter validation rejects an unknown selection and empty or excessive batches before tracing', async () => {
  const { frame } = stage()
  const options = { width: 96, height: 96, samples: 1 }
  await assert.rejects(
    traceExposureStudy(frame, options, [{}, { objects: ['missing'] }]),
    /Unknown metering object/,
  )
  await assert.rejects(traceExposureStudy(frame, options, []), /Too small/)
  await assert.rejects(traceExposureStudy(frame, options, Array(9).fill({})), /Too big/)
})

test(
  'one linear trace supports independent gallery exposure choices and temporary edits',
  { skip: !process.env.TEST_RENDER },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { frame, wall, subject } = stage()
    const original = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Stage',
      scene: frame.scene,
    })
    const options = { width: 96, height: 96, samples: 2, backend: 'cpu', toneMapping: 'filmic' } as const
    const meters = [{}, { objects: 'auto' as const }, { objects: [subject], targetLuma: 80 }]
    const result = await studio.call('exposure_study', { ...options, meters, changes: { exposure: -2 } })
    assert.equal(result.nativeTraces, 1)
    assert.equal(result.shots.length, 3)
    assert.equal(result.shots[1].excludedBackdrop, wall)
    assert.notEqual(result.shots[1].changes.exposure, result.shots[2].changes.exposure)
    const history = await shots(original.revision)
    for (const [i, shot] of result.shots.entries()) {
      const saved = history.find((entry) => entry.id === shot.renderId)!
      assert.equal(!!saved.reusedRadiance, i > 0)
      assert.equal(saved.scene.exposure, shot.changes.exposure)
      assert.deepEqual(saved.metrics, shot.metrics)
      const reference = await traceMetered(
        evaluate({ ...frame.scene, exposure: -2 }),
        options,
        meters[i],
      )
      assert.deepEqual(shot.subject, reference.metrics)
      assert.deepEqual(readFileSync(shot.png), reference.png)
    }
    const current = await studio.call('inspect', {})
    assert.equal(current.revision, original.revision)
    assert.equal(current.scene.exposure, frame.scene.exposure)
  },
)
