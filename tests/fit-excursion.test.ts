import './isolated.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { evaluate, openStudio, fitExcursion } from '../src/sdk.js'
import { rigidWasmFile } from '../src/portable/files.js'
import animation from '../examples/animation.json' with { type: 'json' }
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const box = { shape: 'box', material: 'copper', dimensions: [1, 1, 1], position: [0, 0, 0] }
const scene = evaluate({
  ...animation,
  parts: { slide: box, marker: { ...box, parent: 'slide', position: [1, 0, 0] }, fixed: box },
  animation: {
    duration: 2,
    loop: true,
    tracks: [
      {
        target: 'parts.slide.position',
        interpolation: 'linear',
        keys: [0, 10, 0, 10, 0].map((z, i) => ({ time: i / 2, value: [0, 0, z] })),
      },
    ],
  },
}).scene
const input = {
  object: 'marker',
  controls: ['parts.slide.position'],
  reference: { start: 0, end: 1 },
  window: { start: 1, end: 2 },
  ratio: 0.5,
  tolerance: 1e-4,
  motion: { fps: 4 },
  geometry: { loop: ['marker'], planted: ['fixed'] },
}
test('world travel fit agrees across native and WASM and changes only interior keys', async () => {
  const original = structuredClone(scene)
  const result = await fitExcursion(scene, input)
  assert.deepEqual(result, await fitExcursion(scene, input, wasm))
  assert.deepEqual(scene, original)
  assert.ok(result.passed)
  assert.deepEqual(
    result.trials.map((t) => t.gain),
    [1, 0.5],
  )
  assert.ok(Math.abs(result.trials[1].travelMm! - 5) < 1e-5)
  original.animation!.tracks[0].keys[3].value = [0, 0, 5]
  assert.deepEqual(result.changes?.animation, original.animation)
})
test('reject ambiguous or stationary targets and bound the search', async () => {
  await assert.rejects(fitExcursion(scene, { ...input, reference: { start: 0, end: 1.5 } }), /disjoint/)
  await assert.rejects(fitExcursion(scene, { ...input, object: 'fixed' }), /too small/)
  await assert.rejects(fitExcursion(scene, { ...input, window: { start: 1.1, end: 2 } }), /anchors/)
  await assert.rejects(
    fitExcursion(scene, { ...input, controls: ['parts.fixed.position'] }),
    /continuous/,
  )
  assert.equal((await fitExcursion(scene, { ...input, maxAttempts: 1 })).changes, null)
})
test('only commit passing edits and reproduce preview bytes', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Slide',
    scene,
  })
  const args = { ...input, base, label: 'Adjust' }
  const preview = await studio.call('fit_excursion', args)
  assert.ok(preview.passed && !preview.committed)
  for (const extra of [
    { geometry: { planted: ['marker'] } },
    { visibility: { subjects: ['marker'], minPixels: 90000 } },
  ]) {
    const miss = await studio.call('fit_excursion', {
      ...args,
      ...extra,
      preview: false,
      maxAttempts: 2,
    })
    assert.ok(!miss.passed && !miss.committed)
  }
  assert.equal(
    (await studio.call('fit_excursion', { ...args, preview: false, ratio: 1 })).committed,
    false,
  )
  assert.equal((await studio.call('inspect', {})).revision, base)
  const saved = await studio.call('fit_excursion', { ...args, preview: false })
  assert.ok(saved.committed)
  const playback = await studio.call('audit_motion', {
    revision: saved.revision,
    motion: input.motion,
    shot: false,
    ...input.geometry,
  })
  assert.equal(playback.sha256, preview.sha256)
})
