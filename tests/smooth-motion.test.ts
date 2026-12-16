import './isolated.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { evaluate, openStudio, smoothMotion } from '../src/sdk.js'
import { rigidWasmFile } from '../src/portable/files.js'
import robot from '../benchmarks/sway/reduction/agentic3d/result.json' with { type: 'json' }

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const scene = evaluate(robot).scene
const options: Parameters<typeof smoothMotion>[1] = {
  fps: 96,
  geometry: {
    planted: ['leftSole', 'rightSole'],
    loop: ['head', 'body'],
    chains: ['left', 'right'].map((s) => ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((n) => s + n)),
    toleranceMm: 0.5,
  },
  support: {
    objects: ['leftSole', 'rightSole'],
    planeZ: 0,
    loads: [
      { object: 'body', kg: 2 },
      { object: 'head', kg: 1 },
    ],
    rates: [24, 48, 120, 240],
    minMargin: 2,
    inertial: { gravityMmS2: [0, 0, -9810], staticFriction: 0.6 },
  },
}
test('periodic interpolation preserves all original keys and produces identical native and wasm bytes', async () => {
  const before = structuredClone(scene)
  const fit = await smoothMotion(scene, options)
  assert(fit.changes && fit.selected)
  const web = await smoothMotion(scene, options, wasm)
  assert.deepEqual(web.changes, fit.changes)
  assert.equal(web.selected?.sha256, fit.selected.sha256)
  for (const [i, t] of fit.changes.animation.tracks.entries()) {
    assert.deepEqual(
      t.keys.filter((_, j) => j % 4 === 0),
      before.animation!.tracks[i].keys,
    )
  }
  assert.deepEqual(before, scene)
})
test('invalid timing, discontinuous loops and ambiguous rotations are rejected', async () => {
  const one = { fps: 96, geometry: options.geometry, controls: ['parts.head.rotation'] }
  const changed = structuredClone(scene)
  const keys = changed.animation!.tracks.find((t) => t.target === one.controls[0])!.keys
  const partial = await smoothMotion(scene, one)
  assert.deepEqual(partial.changes?.animation.tracks[0], scene.animation!.tracks[0])
  await assert.rejects(smoothMotion(scene, { ...one, fps: 60 }), /integer multiple/)
  await assert.rejects(smoothMotion(scene, { ...one, controls: ['parts.nope.position'] }), /existing/)
  keys.at(-1)!.value = [0, 0, 1]
  await assert.rejects(smoothMotion(changed, one), /endpoint/)
  keys.at(-1)!.value = [0, 0, 270]
  await assert.rejects(smoothMotion(changed, one), /Unwrap/)
  keys[1].time = 0.02
  await assert.rejects(smoothMotion(changed, one), /uniform/)
})
test('save only passing checked revisions and replay their digest', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene,
    label: 'Robot',
  })
  const args = { base, label: 'Smooth', ...options }
  const miss = await studio.call('smooth_motion', {
    ...args,
    preview: false,
    fps: 72,
  })
  assert(!miss.passed && !miss.committed)
  assert('observations' in miss.results[0])
  assert.equal(miss.results[0].observations?.at(-1)?.passed, false)
  const preview = await studio.call('smooth_motion', args)
  assert(preview.passed && !preview.committed)
  assert.equal((await studio.call('inspect', {})).revision, base)
  const saved = await studio.call('smooth_motion', { ...args, preview: false })
  assert(saved.committed)
  const audit = await studio.call('audit_motion', {
    revision: saved.revision,
    ...options.geometry,
    shot: false,
    motion: { fps: 96 },
  })
  assert.equal(audit.sha256, preview.selected?.sha256)
})
