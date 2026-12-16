import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rigidWasmFile } from '../src/portable/files.js'
import { routeLimb, openStudio, evaluate, glb, auditGlbGaps, auditGlbTrajectory } from '../src/sdk.js'
import { patch, frameSampler } from '../src/scene.js'
import example from '../examples/mesh.json' with { type: 'json' }

const positions: number[] = [],
  indices: number[] = []
for (let i = 0; i <= 10; i++) {
  for (const [y, z] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ])
    positions.push(i, y, z)
  if (i)
    for (let k = 0; k < 4; k++) {
      const a = (i - 1) * 4 + k,
        b = (i - 1) * 4 + ((k + 1) % 4)
      indices.push(a, b, b + 4, a, b + 4, a + 4)
    }
}
indices.push(0, 2, 1, 0, 3, 2, 40, 41, 42, 40, 42, 43)
const scene = {
  ...example,
  assets: { limb: { positions, indices } },
  parts: {
    arm: { shape: 'mesh', asset: 'limb', material: 'clay', dimensions: [10, 1, 1], position: [0, 0, 0] },
    obstacle: { shape: 'box', material: 'slate', dimensions: [1, 1, 1], position: [-1, 6, 0] },
  },
  rigs: {
    arm: {
      root: [-5, 0, 0],
      joint: [0, 0, 0],
      tip: [5, 0, 0],
      target: [3, 0, 0],
      tipRotation: [0, 0, 0],
      targetSpace: 'world',
      pole: [0, 4, 0],
      blend: 2,
    },
  },
  animation: {
    duration: 1,
    tracks: [
      {
        target: 'parts.obstacle.position',
        keys: [
          { time: 0, value: [-1, 6, 0] },
          { time: 1, value: [-1, 0, 0] },
        ],
      },
    ],
  },
}
const frame = evaluate(scene)
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const pairs = [{ first: 'arm', second: 'obstacle', min: 0.2 }]
const pins = Array.from({ length: 4 }, (_, i) => ({
  object: 'arm',
  vertex: 40 + i,
  start: 0,
  end: 1,
  toleranceMm: 0.001,
  anchorMm: [3, i === 0 || i === 3 ? -0.5 : 0.5, i < 2 ? -0.5 : 0.5] as [number, number, number],
}))
const trajectory = { objects: ['arm'], hz: 96, pins, toleranceMm: 0.05 }
const options = {
  name: 'arm',
  trajectory,
  pairs,
  anglesDeg: [65, 10, 45],
  hz: 48,
  window: { start: 0.05, end: 0.95 },
  candidates: [24, 32, 96],
}
test('swivel only the bend pole while four tip vertices remain pinned', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Pinned limb',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const { revision: base, ...report } = await studio.call('route_limb', { revision, ...options })
  assert.equal(base, revision)
  assert.equal((await studio.call('inspect', {})).revision, revision)
  assert.equal(report.status, 'corrected', JSON.stringify(report.attempts))
  assert.equal(report.before.passed, false)
  assert.ok(report.changes && report.delivery?.selected && report.after?.passed)
  assert.equal(report.attempts[0].degrees, 10)
  assert.equal(report.attempts[0].status, 'clearance')
  assert.equal(report.skin?.nonpositive, 0)
  assert.equal(report.skin?.selfContact?.failedSamples, 0)
  const other = await routeLimb(frame, options, wasm)
  assert.equal(other.delivery?.selected?.sha256, report.delivery.selected.sha256)
  const next = evaluate(patch(frame.scene, report.changes))
  assert.deepEqual(next.scene.rigs, frame.scene.rigs)
  const before = frameSampler(frame),
    after = frameSampler(next)
  for (const t of [0, 0.04, 0.05, 0.95, 0.96, 1])
    assert.deepEqual(
      after(t).model.meshes['rig-arm'].positions,
      before(t).model.meshes['rig-arm'].positions,
    )
  const bytes = await glb(next, report.delivery.selected.options)
  const gaps = await auditGlbGaps(bytes, { pairs, continuous: true, hz: 96 }, wasm)
  assert.equal(gaps.sha256, report.delivery.selected.sha256)
  assert.ok(gaps.passed)
  const path = await auditGlbTrajectory(next, bytes, { ...trajectory, hz: 120 }, wasm)
  assert.ok(path.passed)
  assert.equal(path.contacts.length, 4)
  for (const pin of path.contacts) assert.ok(pin.delivered.driftMm < 0.001 && pin.source.driftMm < 1e-9)
})
test('reject an unsafe angle, a missing pin or a conflicting anchor', async () => {
  const small = await routeLimb(frame, { ...options, anglesDeg: [5] })
  assert.equal(small.changes, null)
  await assert.rejects(
    routeLimb(frame, { ...options, trajectory: { ...trajectory, pins: [{ ...pins[0], start: 0.2 }] } }),
    /anchor/,
  )
  const failed = await routeLimb(frame, {
    ...options,
    trajectory: { ...trajectory, pins: [{ ...pins[0], anchorMm: [99, 0, 0] }] },
  })
  assert.equal(failed.changes, null)
  assert.equal(failed.status, 'failed')
  assert.ok(failed.attempts.some((r) => r.status === 'export-failed'))
})

test('a moving shoulder and an existing pole preserve anchored contacts outside the edit window', async () => {
  const moving = evaluate({
    ...scene,
    parts: {
      ...scene.parts,
      arm: { ...scene.parts.arm, parent: 'body' },
      body: { shape: 'box', dimensions: [0.5, 0.5, 0.5], material: 'clay', position: [0, 0, 0] },
    },
    animation: {
      ...scene.animation,
      tracks: [
        ...scene.animation.tracks,
        {
          target: 'parts.body.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [0, 0, 2] },
          ],
        },
        {
          target: 'parts.body.position',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [0.1, 0.1, 0] },
          ],
        },
        {
          target: 'rigs.arm.pole',
          keys: [
            { time: 0, value: [0, 4, -0.5] },
            { time: 0.02, value: [0, 4, 0] },
            { time: 1, value: [0, 4, 0.1] },
          ],
        },
      ],
    },
  })
  const locked = await routeLimb(moving, { ...options, window: { start: 0.49, end: 0.51 } })
  assert.equal(locked.status, 'locked')
  assert.equal(locked.changes, null)
  const result = await routeLimb(moving, options)
  assert.equal(result.status, 'corrected', JSON.stringify(result.attempts))
  assert.ok(result.changes && result.delivery?.selected)
  const corrected = evaluate(patch(moving.scene, result.changes))
  const sample = frameSampler(moving),
    after = frameSampler(corrected)
  for (const t of [0, 0.012, 0.02, 0.04, 0.97, 1]) {
    const old = sample(t).model.meshes['rig-arm'].positions
    const next = after(t).model.meshes['rig-arm'].positions
    assert.ok(next.every((x, i) => Math.abs(x - old[i]) < 1e-10))
  }
  const chosen = result.delivery.results.find(
    (r) => 'sha256' in r && r.sha256 === result.delivery!.selected!.sha256,
  )
  assert.ok(chosen && 'trajectory' in chosen && chosen.trajectory?.holds)
  assert.equal(chosen.trajectory.holds.count, 4)
  assert.ok(chosen.trajectory.holds.maxSourceDriftMm < 1e-9)
  assert.ok(chosen.trajectory.holds.maxPlaybackDriftMm < 0.001)
})

test('export checks the interpolated wrist mesh, including a half-turn lost in a coarse bake', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const twist = {
    ...scene,
    rigs: { arm: { ...scene.rigs.arm, target: [5, 0, 0] } },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'rigs.arm.tipRotation',
          keys: [
            { time: 0, value: [-90, 0, 0] },
            { time: 1, value: [90, 0, 0] },
          ],
        },
      ],
    },
  }
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Wrist turn',
    scene: JSON.parse(JSON.stringify(twist)),
  })
  const selfContact = { objects: ['arm'] }
  const coarse = await studio.call('audit_glb_self_contact', {
    revision,
    ...selfContact,
    motion: { fps: 1 },
    shot: false,
  })
  assert.equal(coarse.results[0].status, 'unresolved')
  assert.equal(coarse.results[0].interval?.[1], 0.5)
  assert.equal(coarse.passed, false)
  const result = await studio.call('optimize_motion', {
    revision,
    selfContact,
    candidates: [1, 2],
    maxRefinements: 1,
  })
  assert.deepEqual(
    result.results.map((r) => r.passed),
    [false, true, true],
  )
  const retry = result.results[2]
  assert.ok(retry.extraTimes && Math.abs(retry.extraTimes[0] - 0.5) < 0.001)
  assert.equal(result.results[0].passed, false)
  assert.ok(result.selected)
})
