import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rigidWasmFile } from '../src/portable/files.js'
import { auditGlbMotion, evaluate, glb, openStudio } from '../src/sdk.js'
import { sha256 } from '../src/digest.js'
import animation from '../examples/animation.json' with { type: 'json' }
import scores from '../benchmarks/sway/scores.json' with { type: 'json' }

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const checks = {
  chains: ['left', 'right'].map((side) =>
    ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((s) => side + s),
  ),
  planted: ['leftBoot', 'leftSole', 'rightBoot', 'rightSole'],
  loop: ['body', 'head', 'leftEye', 'rightEye'],
}
for (const id of ['agentic3d', 'blender'] as const) {
  test('Rust and WASM match independent playback of ' + id, async () => {
    const data = readFileSync(new URL('../benchmarks/sway/' + id + '/result.glb', import.meta.url))
    for (const module of [undefined, wasm]) {
      const result = await auditGlbMotion(data, checks, module)
      assert.equal(result.sha256, scores[id].sha256)
      assert.equal(result.sampleCount, 481)
      assert.equal(result.passed, true)
      assert.equal(result.results.length, 12)
      const peak = Math.max(...result.results.map((r) => r.maxErrorMm))
      assert.ok(Math.abs(peak - scores[id].linkGapMm) < 1e-6)
      assert.ok(result.results.slice(4).every((r) => r.maxErrorMm < 1e-6))
    }
  })
}
const part = { shape: 'box', material: 'copper', dimensions: [1, 1, 1] }
const scene = {
  ...animation,
  parts: {
    rod: { ...part, dimensions: [20, 1, 1], position: [0, 0, 0] },
    a: { ...part, position: [-10, 0, 0] },
    b: { ...part, position: [10, 0, 0] },
  },
  animation: {
    duration: 1,
    loop: false,
    tracks: [
      {
        target: 'parts.rod.rotation',
        keys: [
          { time: 0, value: [0, 0, 0] },
          { time: 1, value: [0, 0, 90] },
        ],
      },
      {
        target: 'parts.a.position',
        keys: [
          { time: 0, value: [-10, 0, 0] },
          { time: 1, value: [0, -10, 0] },
        ],
      },
      {
        target: 'parts.b.position',
        keys: [
          { time: 0, value: [10, 0, 0] },
          { time: 1, value: [0, 10, 0] },
        ],
      },
    ],
  },
}
test('CLI/SDK command finds a between-key separation and preserves history', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'hinge',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const input = { revision, chains: [['a', 'rod', 'b']], motion: { fps: 1 }, shot: false }
  const coarse = await studio.call('audit_motion', { ...input, substeps: 1 })
  assert.ok(coarse.passed)
  const result = await studio.call('audit_motion', {
    ...input,
    substeps: 4,
    planted: ['a'],
    loop: ['rod'],
  })
  assert.equal(result.passed, false)
  assert.equal(result.sampleCount, 5)
  assert.equal(result.sha256, sha256(await glb(evaluate(scene), { motion: { fps: 1 }, shot: false })))
  const [gap, plant, loop] = result.results
  assert.equal(gap.failures, 3)
  assert.equal(gap.firstFailure, 0.25)
  assert.equal(gap.worstTime, 0.5)
  assert.ok(Math.abs(gap.maxErrorMm - (10 - Math.sqrt(50))) < 1e-5)
  assert.equal(plant.failures, 4)
  assert.equal(loop.firstFailure, 1)
  assert.equal(loop.failures, 1)
  const held = await studio.call('audit_motion', { ...input, motion: { fps: 1, interpolation: 'STEP' } })
  assert.ok(held.passed)
  assert.equal((await studio.call('inspect', {})).revision, revision)
})
test('reject empty, ambiguous or missing measurements and static files', async () => {
  const f = evaluate(scene)
  const data = await glb(f, { motion: { fps: 1 } })
  await assert.rejects(auditGlbMotion(data, {}), /Choose/)
  await assert.rejects(auditGlbMotion(data, { chains: [['a', 'rod', 'a']] }), /distinct/)
  await assert.rejects(auditGlbMotion(data, { planted: ['missing'] }), /Missing mesh/)
  await assert.rejects(auditGlbMotion(await glb(f), { loop: ['rod'] }), /one animation/)
})

test('keeps the same physical link ends when the joint positions swap', async () => {
  const swap = {
    ...scene,
    animation: {
      ...scene.animation,
      tracks: [
        {
          target: 'parts.a.position',
          keys: [
            { time: 0, value: [-10, 0, 0] },
            { time: 1, value: [10, 0, 0] },
          ],
        },
        {
          target: 'parts.b.position',
          keys: [
            { time: 0, value: [10, 0, 0] },
            { time: 1, value: [-10, 0, 0] },
          ],
        },
      ],
    },
  }
  const bytes = await glb(evaluate(swap), { motion: { fps: 1, interpolation: 'STEP' } })
  const report = await auditGlbMotion(bytes, { chains: [['a', 'rod', 'b']] })
  assert.equal(report.passed, false)
  assert.equal(report.results[0].firstFailure, 1)
  assert.ok(Math.abs(report.results[0].maxErrorMm - 20) < 1e-6)
})
