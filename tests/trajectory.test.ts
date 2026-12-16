import './isolated.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { auditGlbTrajectory, evaluate, glb, openStudio, optimizeMotion } from '../src/sdk.js'
import { rigidWasmFile } from '../src/portable/files.js'
import animation from '../examples/animation.json' with { type: 'json' }

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const box = { shape: 'box', material: 'copper', dimensions: [8, 6, 2], position: [0, 0, 0] }
const frame = evaluate({
  ...animation,
  parts: {
    hub: box,
    hand: { ...box, parent: 'hub' },
    carriage: box,
  },
  animation: {
    duration: 1,
    loop: false,
    tracks: [
      {
        target: 'parts.hub.rotation',
        keys: [
          [0, 0],
          [1 / 16, 90],
          [1 / 8, 0],
          [1, 0],
        ].map(([time, angle]) => ({ time, value: [0, 0, angle] })),
      },
      {
        target: 'parts.carriage.position',
        keys: [
          { time: 0, value: [0, 0, 0] },
          { time: 1, value: [10, 0, 0] },
        ],
      },
    ],
  },
})
const trajectory = { objects: ['hand', 'carriage'], hz: 4, toleranceMm: 0.1 }
const geometry = { loop: ['hand'] }
test('off-grid wrist turn changes vertices while the center and endpoint checks pass', async () => {
  const coarse = await glb(frame, { motion: { fps: 4 }, shot: false })
  const native = await auditGlbTrajectory(frame, coarse, trajectory)
  const web = await auditGlbTrajectory(frame, coarse, trajectory, wasm)
  assert.deepEqual(native, web)
  assert.equal(native.sampleCount, 7)
  assert.equal(native.passed, false)
  const [hand, carriage] = native.results
  assert.equal(hand.firstFailure, 1 / 16)
  assert.equal(hand.failures, 1)
  assert.ok(Math.abs(hand.maxErrorMm - Math.sqrt(50)) < 1e-6)
  assert.equal(carriage.failures, 0)
  const fine = await glb(frame, { motion: { fps: 16 }, shot: false })
  assert.ok((await auditGlbTrajectory(frame, fine, trajectory)).passed)
  await assert.rejects(
    auditGlbTrajectory(frame, coarse, { ...trajectory, duration: 0.5 }),
    /duration differs/,
  )
  await assert.rejects(
    auditGlbTrajectory(frame, coarse, { ...trajectory, objects: ['missing'] }),
    /visible rigid/,
  )
})
test('source comparison disqualifies the smallest file without a hand-authored waypoint', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Gesture',
    scene: frame.scene,
  })
  const original = await optimizeMotion(frame, { geometry, candidates: [4, 16] })
  assert.equal(original.selected?.options.motion.fps, 4)
  const search = await studio.call('optimize_motion', {
    revision,
    geometry,
    trajectory,
    candidates: [4, 16],
  })
  assert.equal(search.selected?.options.motion.fps, 16)
  const report = await studio.call('audit_trajectory', {
    revision,
    ...trajectory,
    motion: { fps: 16 },
    shot: false,
  })
  assert.ok(report.passed)
  assert.equal(report.sha256, search.selected?.sha256)
  const slipping = await studio.call('audit_trajectory', {
    revision,
    ...trajectory,
    motion: { fps: 16 },
    pins: [{ object: 'carriage', vertex: 0, start: 0, end: 1 }],
  })
  assert.equal(slipping.contacts[0].source.passed, false)
  assert.equal((await studio.call('inspect', {})).revision, revision)
})

test('an observation grid that aliases a complete turn cannot certify a still pose', async () => {
  const spinning = evaluate({
    ...frame.scene,
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.hub.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [0, 0, 360] },
          ],
        },
        frame.scene.animation!.tracks[1],
      ],
    },
  })
  const lost = await glb(spinning, { shot: false, motion: { fps: 1 } })
  await assert.rejects(auditGlbTrajectory(spinning, lost, { ...trajectory, hz: 1 }), /half-turn/)
  const actual = await auditGlbTrajectory(spinning, lost, trajectory)
  assert.equal(actual.passed, false)
  assert.equal(actual.results[0].worstTime, 0.5)
  assert.ok(Math.abs(actual.results[0].maxErrorMm - 10) < 1e-5)
  const moving = await glb(spinning, { shot: false, motion: { fps: 8 } })
  const stationary = evaluate({
    ...frame.scene,
    animation: { duration: 1, tracks: [frame.scene.animation!.tracks[1]] },
  })
  await assert.rejects(auditGlbTrajectory(stationary, moving, { ...trajectory, hz: 1 }), /half-turn/)
})

test('a faithful export still fails a sliding source contact between off-grid boundaries', async () => {
  const bytes = await glb(frame, { motion: { fps: 16 } })
  const pin = { object: 'carriage', vertex: 0, start: 0.31, end: 0.41 }
  const options = { ...trajectory, pins: [pin] }
  const audit = await auditGlbTrajectory(frame, bytes, options)
  assert.equal(audit.passed, false)
  assert.equal(audit.results[1].failures, 0)
  const { source, delivered } = audit.contacts[0]
  for (const result of [source, delivered]) {
    assert.equal(result.passed, false)
    assert.equal(result.worstTime, pin.end)
    assert.ok(Math.abs(result.slideMm - 1) < 1e-5)
    assert.ok(result.riseMm + result.dropMm < 1e-5)
  }
  const search = await optimizeMotion(frame, { trajectory: options, candidates: [16, 32] })
  assert.equal(search.selected, null)
  for (const [change, error] of [
    [{ vertex: 999 }, /vertex/],
    [{ object: 'hub' }, /Select pinned/],
    [{ end: 2 }, /interval/],
    [{ end: 0.31 }, /interval/],
  ] as const) {
    await assert.rejects(
      auditGlbTrajectory(frame, bytes, { ...trajectory, pins: [{ ...pin, ...change }] }),
      error,
    )
  }
})
