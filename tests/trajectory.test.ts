import './isolated.js'
import { NodeIO } from '@gltf-transform/core'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  auditGlbTrajectory,
  evaluate,
  glb,
  openStudio,
  optimizeMotion,
  retimeAnimation,
  playbackTime,
} from '../src/sdk.js'
import { rigidWasmFile } from '../src/portable/files.js'
import physics from '../examples/physics.json' with { type: 'json' }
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

test('parent rotation slips a pinned child between three clean source and delivery samples', async () => {
  const [x, y] = [4, 3] // First corner of the 8 × 6 mm box after scale.
  function turn(degrees: number) {
    const a = (degrees * Math.PI) / 180
    const shift = [x - x * Math.cos(a) + y * Math.sin(a), y - x * Math.sin(a) - y * Math.cos(a), 0]
    return evaluate({
      ...frame.scene,
      animation: {
        duration: 1,
        loop: false,
        tracks: [
          frame.scene.animation!.tracks[1],
          {
            target: 'parts.hub.rotation',
            keys: [0, 0.5, 1].map((time) => ({ time, value: [0, 0, time === 0.5 ? degrees : 0] })),
          },
          {
            target: 'parts.hub.position',
            keys: [0, 0.5, 1].map((time) => ({
              time,
              value: time === 0.5 ? shift : [0, 0, 0],
            })),
          },
        ],
      },
    })
  }
  const moving = turn(90)
  const bytes = await glb(moving, { shot: false, motion: { fps: 2 } })
  const input = {
    objects: ['hand'],
    hz: 2,
    toleranceMm: 0.1,
    pins: [{ object: 'hand', vertex: 0, start: 0, end: 1 }],
  }
  const report = await auditGlbTrajectory(moving, bytes, input)
  assert.deepEqual(report, await auditGlbTrajectory(moving, bytes, input, wasm))
  const { source, delivered, continuous } = report.contacts[0]
  assert.equal(report.sampleCount, 9)
  assert.equal(source.passed, false)
  assert.equal(delivered.passed, false)
  assert.equal(report.passed, false)
  assert.equal(continuous.status, 'violation')
  assert.equal(continuous.sample, 0.25)
  assert.ok(Math.abs(continuous.errorMm! - 5 * (1 - Math.SQRT1_2)) < 1e-5)
  const observed = report.contacts[0].sourceAtSample!
  assert.equal(observed.sample, 0.25)
  assert.equal(observed.passed, false)
  assert.ok(Math.abs(observed.errorMm! - 5 * (1 - Math.SQRT1_2)) < 1e-10)
  const loose = { ...input, toleranceMm: 1.5 }
  assert.equal((await auditGlbTrajectory(moving, bytes, loose)).passed, true)
  const limited = await auditGlbTrajectory(moving, bytes, { ...loose, pinDepth: 0 })
  assert.equal(limited.contacts[0].continuous.status, 'unresolved')
  assert.equal(limited.passed, false)
  assert.equal(limited.contacts[0].sourceAtSample, undefined)
  // The source must fail even if the only bake drops the entire turn.
  const path = { ...input, toleranceMm: 50, pins: [{ ...input.pins[0], toleranceMm: 0.1 }] }
  // Keep total angular travel below the separate half-turn guard.
  const smaller = turn(60)
  const looped = evaluate(
    retimeAnimation({ ...smaller.scene, animation: { ...smaller.scene.animation!, loop: true } }, 2, {
      start: 0,
      end: 0.5,
    }),
  )
  const cycle = looped.scene.animation!.duration
  const loopBytes = await glb(looped, { motion: { duration: cycle * 2, fps: 2 }, shot: false })
  const delayed = await auditGlbTrajectory(looped, loopBytes, {
    ...path,
    duration: cycle * 2,
    pins: [{ ...path.pins[0], start: cycle, end: cycle + 1 }],
  })
  const delayedPin = delayed.contacts[0]
  assert.equal(delayedPin.source.passed, false)
  assert.equal(delayedPin.source.worstTime, cycle + playbackTime(looped.scene.animation!, 0.25))
  const hidden = await optimizeMotion(smaller, { trajectory: path, candidates: [1] })
  assert.equal(hidden.passed, false)
  assert.equal(hidden.sourceFailure?.continuous.status, 'clear')
  assert.equal(hidden.sourceFailure?.delivered.passed, true)
  assert.equal(hidden.sourceFailure?.source.passed, false)
  assert.ok(Math.abs(hidden.sourceFailure!.source.driftMm - 5 * (1 - Math.cos(Math.PI / 6))) < 1e-10)
  for (const candidates of [
    [1, 2],
    [2, 1],
  ]) {
    const search = await optimizeMotion(smaller, { trajectory: path, candidates, maxRefinements: 3 })
    assert.equal(search.selected, null)
    assert.equal(search.sourceFailure?.source.passed, false)
    assert.deepEqual(
      search.results.map((r) => r.passed),
      [false, false],
    )
  }
})

test('a short STEP excursion is checked at its first instant, including the closing pin boundary', async () => {
  const still = evaluate({
    ...frame.scene,
    animation: {
      duration: 1,
      loop: false,
      tracks: [
        { target: 'parts.carriage.position', keys: [0, 1].map((time) => ({ time, value: [0, 0, 0] })) },
      ],
    },
  })
  const io = new NodeIO()
  const doc = await io.readBinary(await glb(frame, { motion: { fps: 4 }, shot: false }))
  const channel = doc
    .getRoot()
    .listAnimations()[0]
    .listChannels()
    .find((c) => c.getTargetNode()?.getName() === 'carriage' && c.getTargetPath() === 'translation')!
  const sampler = channel.getSampler()!
  sampler.setInterpolation('STEP')
  sampler.setInput(
    sampler
      .getInput()!
      .clone()
      .setArray(new Float32Array([0, 0.3125, 0.3126, 1])),
  )
  sampler.setOutput(
    sampler
      .getOutput()!
      .clone()
      .setArray(new Float32Array([0, 0, 0, 0, 0, -2, 0, 0, 0, 0, 0, 0])),
  )
  const bytes = await io.writeBinary(doc)
  const pin = { object: 'carriage', vertex: 0, start: 0, end: 1 }
  const input = {
    objects: ['carriage'],
    hz: 2,
    toleranceMm: 0.1,
    pins: [pin, { ...pin, end: 0.3124 }, { ...pin, minRiseMm: 0.05 }],
  }
  const audit = await auditGlbTrajectory(still, bytes, input)
  assert.deepEqual(audit, await auditGlbTrajectory(still, bytes, input, wasm))
  const [full, before, swing] = audit.contacts
  const [through] = (
    await auditGlbTrajectory(still, bytes, { ...input, pins: [{ ...pin, end: 0.3125 }] })
  ).contacts
  assert.ok(full.source.passed && full.delivered.passed)
  assert.equal(full.continuous.sample, 0.3125)
  assert.deepEqual(full.sourceAtSample, { sample: 0.3125, errorMm: 0, passed: true })
  assert.equal(swing.sourceAtSample?.passed, true)
  assert.equal(through.sourceAtSample?.passed, true)
  assert.equal(before.sourceAtSample, undefined)
  assert.equal(before.passed, true)
  assert.equal(through.continuous.status, 'violation')
  assert.equal(through.continuous.sample, 0.3125)
  assert.equal(swing.continuous.status, 'violation')
  assert.ok(Math.abs(swing.continuous.errorMm! - 2) < 1e-5)
})

test('linear swing clearance ignores lateral speed even without subdivision', async () => {
  const swing = evaluate({
    ...frame.scene,
    animation: {
      loop: false,
      duration: 1,
      tracks: [
        {
          target: 'parts.carriage.position',
          keys: [0, 0.5, 1].map((time) => ({ time, value: [1000 * time, 0, time === 0.5 ? 2 : 0] })),
        },
      ],
    },
  })
  const bytes = await glb(swing, { motion: { fps: 2 }, shot: false })
  const input = {
    objects: ['carriage'],
    hz: 2,
    pinDepth: 0,
    toleranceMm: 0.001,
    pins: [{ object: 'carriage', vertex: 0, start: 0, end: 1, minRiseMm: 2 }],
  }
  const audit = await auditGlbTrajectory(swing, bytes, input)
  assert.equal(audit.contacts[0].continuous.status, 'clear')
  assert.ok(audit.passed)
})

test('trajectory samples every simulated tick within a pin and stops at the capture limit', async () => {
  const scene = evaluate({ ...physics, physics: { ...physics.physics, dt: 1 / 30 } })
  const simulation = { tick: 6 }
  const bytes = await glb(scene, { simulation, motion: { duration: 0.4, fps: 5 }, shot: false })
  const audit = await auditGlbTrajectory(scene, bytes, {
    simulation,
    duration: 0.4,
    objects: ['tray'],
    pins: [{ object: 'tray', vertex: 0, start: 0, end: 0.4 }],
    hz: 5,
  })
  assert.equal(audit.sampleCount, 8)
  assert.ok(audit.passed)
})

test('a stationary vertex hold can hide an abrupt reversal at the end of the stance', async () => {
  const turn = evaluate({
    ...frame.scene,
    animation: {
      duration: 1,
      loop: false,
      tracks: [
        {
          target: 'parts.carriage.position',
          keys: [
            [0, 0],
            [0.25, 0],
            [0.5, 1],
            [0.75, 0],
            [1, 0],
          ].map(([time, x]) => ({ time, value: [x, 0, 0] })),
        },
      ],
    },
  })
  const bytes = await glb(turn, { motion: { fps: 4 }, shot: false })
  const options = {
    objects: ['carriage'],
    pins: [{ object: 'carriage', vertex: 0, start: 0, end: 0.24999999 }],
    hz: 4,
    toleranceMm: 0.01,
  }
  assert.ok((await auditGlbTrajectory(turn, bytes, options)).passed)
  const strict = { ...options, kinematics: { maxSpeedMmS: 5, maxAccelerationMmS2: 31 } }
  const audit = await auditGlbTrajectory(turn, bytes, strict)
  assert.deepEqual(audit, await auditGlbTrajectory(turn, bytes, strict, wasm))
  assert.equal(audit.passed, false)
  assert.equal(audit.contacts[0].passed, true)
  const rates = audit.results[0].kinematics!
  assert.equal(rates.velocityMmS.source.value, 4)
  assert.equal(rates.accelerationMmS2.source.value, 32)
  assert.equal(rates.accelerationMmS2.source.time, 0.5)
  assert.ok(rates.accelerationMmS2.error.value < 1e-5)
  const search = await optimizeMotion(turn, { trajectory: strict, candidates: [4], maxRefinements: 3 })
  assert.equal(search.selected, null)
  assert.equal(search.results.length, 1)
})

test('a velocity mismatch can reject a visually close bake and insert a missing source pose', async () => {
  const pulse = evaluate({
    ...frame.scene,
    animation: {
      duration: 1,
      loop: false,
      tracks: [
        {
          target: 'parts.carriage.position',
          keys: [
            [0, 0],
            [0.5, 1],
            [1, 1],
          ].map(([time, x]) => ({ time, value: [x, 0, 0] })),
        },
      ],
    },
  })
  const path = {
    objects: ['carriage'],
    hz: 4,
    toleranceMm: 1,
    kinematics: { maxVelocityErrorMmS: 0.1, maxAccelerationErrorMmS2: 0.1 },
  }
  const search = await optimizeMotion(pulse, { trajectory: path, candidates: [1], maxRefinements: 1 })
  assert.equal(search.results[0].passed, false)
  assert.deepEqual(search.selected?.options.motion.extraTimes, [0.5])
  assert.deepEqual(
    search,
    await optimizeMotion(pulse, { trajectory: path, candidates: [1], maxRefinements: 1 }, wasm),
  )
})

test('closure alone misses a velocity reversal and one additional source key repairs it', async () => {
  const moving = evaluate({
    ...frame.scene,
    animation: {
      duration: 1,
      loop: true,
      tracks: [
        {
          target: 'parts.carriage.position',
          keys: [0, 1, 2, -1, 0].map((x, i) => ({ time: i / 4, value: [x, 0, 0] })),
        },
      ],
    },
  })
  const path = {
    objects: ['carriage'],
    hz: 4,
    toleranceMm: 5,
    kinematics: { loop: { maxGapMm: 0.001, maxVelocityJumpMmS: 0.01 } },
  }
  const bytes = await glb(moving, { motion: { fps: 2 }, shot: false })
  const audit = await auditGlbTrajectory(moving, bytes, path)
  assert.deepEqual(audit, await auditGlbTrajectory(moving, bytes, path, wasm))
  const join = audit.results[0].kinematics!.loop!
  assert.ok(join.gapMm.passed)
  assert.ok(join.velocityJumpMmS.source.passed)
  assert.ok(Math.abs(join.velocityJumpMmS.delivered.value - 8) < 1e-5)
  assert.equal(audit.passed, false)
  const search = await optimizeMotion(moving, { trajectory: path, candidates: [2], maxRefinements: 1 })
  assert.deepEqual(search.selected?.options.motion.extraTimes, [0.75])
  assert.equal(search.results[0].passed, false)
})
test('a reset exactly at the last key cannot hide an open authored loop', async () => {
  const moving = evaluate({
    ...frame.scene,
    animation: {
      duration: 1,
      loop: true,
      tracks: [
        {
          target: 'parts.carriage.position',
          keys: [0, 1, 2].map((x, i) => ({ time: i / 2, value: [x, 0, 0] })),
        },
      ],
    },
  })
  const path = {
    objects: ['carriage'],
    hz: 4,
    toleranceMm: 5,
    kinematics: { loop: { maxGapMm: 0.001, maxVelocityJumpMmS: 100 } },
  }
  const bytes = await glb(moving, { motion: { fps: 2 }, shot: false })
  const audit = await auditGlbTrajectory(moving, bytes, path)
  const join = audit.results[0].kinematics!.loop!
  assert.ok(join.gapMm.delivered.passed)
  assert.ok(Math.abs(join.gapMm.source.value - 2) < 1e-9)
  assert.equal(audit.passed, false)
  const search = await optimizeMotion(moving, { trajectory: path, candidates: [2], maxRefinements: 3 })
  assert.equal(search.selected, null)
  assert.equal(search.results.length, 1)
})

test('loop checks sample the last held STEP before a float32 endpoint reset', async () => {
  const moving = evaluate({
    ...frame.scene,
    animation: {
      duration: 0.3,
      loop: false,
      tracks: [
        {
          target: 'parts.carriage.position',
          interpolation: 'step',
          keys: [0, 1, 2, 0].map((x, i) => ({ time: i / 10, value: [x, 0, 0] })),
        },
      ],
    },
  })
  const bytes = await glb(moving, { motion: { fps: 10, interpolation: 'STEP' }, shot: false })
  const path = {
    objects: ['carriage'],
    hz: 10,
    toleranceMm: 5,
    kinematics: { loop: { maxGapMm: 0.01, maxVelocityJumpMmS: 100 } },
  }
  const audit = await auditGlbTrajectory(moving, bytes, path)
  assert.deepEqual(audit, await auditGlbTrajectory(moving, bytes, path, wasm))
  const join = audit.results[0].kinematics!.loop!
  assert.ok(Math.abs(join.gapMm.delivered.value - 2) < 1e-5)
  assert.equal(join.gapMm.source.value, 2)
  assert.equal(audit.passed, false)
})
