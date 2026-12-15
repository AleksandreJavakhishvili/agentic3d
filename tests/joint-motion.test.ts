import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { evaluate, openStudio, type JointSolve } from '../src/sdk.js'
import { replayJointData } from '../src/physics/joint-replay.js'
import { jointPacket } from '../src/physics/joint-packet.js'
import trip from '../examples/return-trip.json' with { type: 'json' }
import rotor from '../examples/weighted-rotor.json' with { type: 'json' }

const check = !!process.env.TEST_LEAN
const motionLimits = { maxLinearMmS: 1000, maxAngularRadS: 100 }
test('joint motion checks the whole mechanism between subdivisions', async (t) => {
  const s = openStudio()
  t.after(() => s.close())
  const scene = evaluate({
    ...trip,
    physics: { ...trip.physics, dt: 1 / 30, substeps: 2, motorStepLimit: 0.5 },
  }).scene
  await s.call('replace', { base: 1, scene, label: 'moving rail' })
  const { jointCertificate: c } = await s.call('simulate', {
    steps: 1,
    jointCertificate: { tick: 1, motionLimits },
  })
  assert.ok(c)
  const { packetId, sha256, leanSha256 } = c
  const verdict = await s.call('verify_joints', { packetId, sha256, leanSha256, check })
  assert.equal(verdict.sceneReplayed, true)
  assert.equal(verdict.motionChecks, 8)
  assert.equal(verdict.firstMotionSolve, 0)
  assert.equal(verdict.status, check ? 'verified' : 'unchecked', JSON.stringify(verdict))
  const data = JSON.parse(await readFile(c.observations, 'utf8'))
  const changed = (opts: object) => jointPacket(JSON.stringify({ ...data, ...opts }))
  await assert.rejects(
    changed({ version: 13, drift: undefined, motionLimits: undefined }),
    /motion limits/,
  )
  await assert.rejects(changed({ version: 11, drift: undefined }), /motion limits/)
  await assert.rejects(changed({ motionLimits: { ...motionLimits, maxAngularRadS: -1 } }))
  const bounded = { ...motionLimits, correction: { maxLinearMm: 0.01, maxAngularRad: 1e-5 } }
  await assert.rejects(
    changed({ version: 13, drift: undefined, motionLimits: bounded }),
    /require recorded joint drift/,
  )
  await assert.rejects(
    changed({ motionLimits: { ...bounded, correction: { maxLinearMm: -1, maxAngularRad: 0 } } }),
  )
  const samples = structuredClone(data.samples) as JointSolve[]
  for (const joint of samples[1].joints) for (const mount of joint.mounts!) mount.center[0] += 1
  const jump = await (await changed({ samples, motionLimits: bounded })).report(check)
  assert.deepEqual(jump.peakCorrectionMm, {
    body: 'car',
    solve: 1,
    value: 1,
    tick: 1,
    substep: 1,
    subdivision: 2,
  })
  if (check) {
    assert.equal((await (await changed({ samples })).report(true)).status, 'verified')
    assert.equal(jump.status, 'rejected')
    assert.equal(jump.failedCheck, 'jointPositionCorrection')
    assert.equal(jump.failedBody, 'car')
    assert.equal(jump.failedSubdivision, 2)
  }
  for (const joint of (data.samples[1] as JointSolve).joints)
    for (const mount of joint.mounts!) mount.center[0] += 1000
  const legacy = await changed({ version: 11, drift: undefined, motionLimits: undefined })
  const current = await changed({})
  if (check) {
    assert.equal((await legacy.report(true)).status, 'verified')
    const failure = await current.report(true)
    assert.equal(failure.status, 'rejected')
    assert.equal(failure.failedCheck, 'jointDisplacement')
    assert.equal(failure.failedBody, 'rail')
    assert.equal(failure.failedSubdivision, 2)
  }
})
test('motion review retains pose bounds and checks the shortest turn', async (t) => {
  const s = openStudio()
  t.after(() => s.close())
  await s.call('replace', {
    base: (await s.call('inspect', {})).revision,
    scene: evaluate(rotor).scene,
    label: 'turns',
  })
  const poseLimits = { maxLinearMm: 1e-7, maxAngularRad: 1e-7 }
  const { jointCertificate: p } = await s.call('simulate', {
    steps: 5,
    jointCertificate: { tick: 5, poseLimits },
  })
  assert.ok(p)
  const { certificate: c } = await s.call('review_joints', {
    packetId: p.packetId,
    sha256: p.sha256,
    motionLimits,
    check,
  })
  assert.equal(c.status, check ? 'verified' : 'unchecked', JSON.stringify(c))
  assert.equal(c.firstMotionSolve, 0)
  assert.equal(c.motionChecks, 16)
  assert.deepEqual(c.poseLimits, poseLimits)
  const { certificate: tight } = await s.call('review_joints', {
    packetId: c.packetId,
    sha256: c.sha256,
    motionLimits: { ...motionLimits, maxAngularRadS: 0 },
    check,
  })
  assert.notEqual(c.leanSha256, tight.leanSha256)
  if (check) {
    assert.equal(tight.status, 'rejected')
    assert.equal(tight.failedCheck, 'jointTurn')
    assert.equal(tight.failedTick, 5)
    assert.equal(tight.failedSubstep, 1)
  }
  const single = evaluate({ ...rotor, physics: { ...rotor.physics, substeps: 1 } }).scene
  await s.call('replace', {
    base: (await s.call('inspect', {})).revision,
    scene: single,
    label: 'single solve',
  })
  const { jointCertificate: one } = await s.call('simulate', {
    steps: 2,
    jointCertificate: { tick: 2, motionLimits },
  })
  assert.ok(one)
  const { packetId, sha256, leanSha256 } = one
  const verified = await s.call('verify_joints', { packetId, sha256, leanSha256, check })
  assert.equal(verified.status, check ? 'verified' : 'unchecked', JSON.stringify(verified))
  assert.equal(verified.solves, 1)
  assert.equal(verified.motionChecks, 4)
  assert.equal(verified.firstMotionSolve, 0)
  const raw = JSON.parse(await readFile(one.observations, 'utf8'))
  const edit = (fields: object) => jointPacket(JSON.stringify({ ...raw, ...fields }))
  await assert.rejects(edit({ startPoses: undefined }), /window start/)
  await assert.rejects(edit({ startPoses: raw.startPoses.slice(1) }), /each endpoint/)
  const repeated = structuredClone(raw.startPoses)
  repeated[1] = repeated[0]
  await assert.rejects(edit({ startPoses: repeated }), /each endpoint/)
  await assert.rejects(
    edit({ version: 13, drift: undefined, startPoses: undefined }),
    /at least two solves/,
  )
  const shifted = structuredClone(raw.startPoses)
  shifted[0].center[0] += 100
  const altered = await edit({ startPoses: shifted })
  assert.notEqual((await altered.report(false)).leanSha256, leanSha256)
  const saved = JSON.parse(await readFile(one.scene, 'utf8'))
  await assert.rejects(
    replayJointData(JSON.stringify({ ...raw, startPoses: shifted }), saved, false),
    /window start at tick 2/,
  )
  if (check) {
    const failure = await altered.report(true)
    assert.equal(failure.status, 'rejected')
    assert.equal(failure.failedCheck, 'jointDisplacement')
    assert.equal(failure.failedBody, shifted[0].name)
    assert.equal(failure.failedSample, 0)
    const invalid = structuredClone(raw.startPoses)
    invalid[0].orientation = [0, 0, 0, 0]
    const bad = await (await edit({ startPoses: invalid })).report(true)
    assert.equal(bad.status, 'rejected')
    assert.equal(bad.failedCheck, 'jointStart')
  }
  const legacy = JSON.parse(await readFile(c.observations, 'utf8'))
  delete legacy.startPoses
  delete legacy.drift
  legacy.version = 13
  const report = await (await jointPacket(JSON.stringify(legacy))).report(false)
  assert.equal(report.firstMotionSolve, 1)
  assert.equal(report.motionChecks, 12)
})

test('free drift catches full rotations and out-and-back travel hidden between endpoints', async (t) => {
  const s = openStudio()
  t.after(() => s.close())
  const dial = (await import('../examples/dial-catch.json', { with: { type: 'json' } })).default
  const { hub, hand } = dial.physics.bodies
  const { a, b, axis, anchorA } = trip.physics.joints.shuttle
  const rotation = evaluate({
    ...dial,
    game: undefined,
    parts: { ...dial.parts, hand: { ...dial.parts.hand, position: dial.parts.hub.position } },
    physics: {
      backend: 'native',
      dt: 1 / 30,
      gravity: [0, 0, 0],
      bodies: { hub, hand: { ...hand, angularVelocity: [0, 0, 60 * Math.PI], ccd: false } },
      joints: { sweep: { type: 'hinge', axis: [0, 0, 1], a: 'hub', b: 'hand' } },
    },
  })
  const excursion = evaluate({
    ...trip,
    game: undefined,
    physics: {
      backend: 'native',
      dt: 1 / 30,
      gravity: [-36000, 0, 0],
      joints: { shuttle: { type: 'slider', a, b, axis, anchorA } },
      bodies: {
        ...trip.physics.bodies,
        car: { ...trip.physics.bodies.car, velocity: [600, 0, 0], ccd: false },
      },
    },
  })
  for (const [frame, body, predicate] of [
    [rotation, 'hand', 'jointSpin'],
    [excursion, 'car', 'jointSpeed'],
  ] as const) {
    await s.call('replace', {
      base: (await s.call('inspect', {})).revision,
      scene: frame.scene,
      label: body,
    })
    const { jointCertificate: c } = await s.call('simulate', {
      steps: 1,
      jointCertificate: { tick: 1, motionLimits: { maxLinearMmS: 1, maxAngularRadS: 1 }, check },
    })
    assert.ok(c)
    assert.equal(c.solves, 1)
    assert.equal(c.driftChecks, 1)
    const data = JSON.parse(await readFile(c.observations, 'utf8'))
    await assert.rejects(jointPacket(JSON.stringify({ ...data, drift: [[]] })), /Incomplete joint drift/)
    const legacy = await jointPacket(JSON.stringify({ ...data, version: 13, drift: undefined }))
    if (check) {
      assert.equal(c.status, 'rejected', JSON.stringify(c))
      assert.equal(c.failedCheck, predicate)
      assert.equal(c.failedBody, body)
      assert.equal((await legacy.report(true)).status, 'verified')
    }
    const { certificate: relaxed } = await s.call('review_joints', {
      packetId: c.packetId,
      sha256: c.sha256,
      motionLimits: {
        maxLinearMmS: 601,
        maxAngularRadS: 189,
        correction: { maxLinearMm: 1e-7, maxAngularRad: 1e-7 },
      },
      check,
    })
    assert.equal(relaxed.status, check ? 'verified' : 'unchecked', JSON.stringify(relaxed))
    assert.equal(relaxed.driftChecks, 1)
    assert.equal(relaxed.correctionChecks, 1)
    assert.ok(relaxed.peakCorrectionMm!.value < 1e-7)
    assert.ok(relaxed.peakCorrectionRad!.value < 1e-7)
    if (body === 'hand') {
      const { packetId, sha256, leanSha256 } = relaxed
      const replay = await s.call('verify_joints', { packetId, sha256, leanSha256, check: false })
      assert.equal(replay.sceneReplayed, true)
      data.motionLimits = relaxed.motionLimits
      data.drift[0][0].spin[2] = 1
      const altered = await (await jointPacket(JSON.stringify(data))).report(check)
      assert.ok(Math.abs(altered.peakCorrectionRad!.value - 1 / 30) < 1e-10)
      if (check) {
        assert.equal(altered.status, 'rejected')
        assert.equal(altered.failedCheck, 'jointRotationCorrection')
        assert.equal(altered.failedBody, body)
      }
    }
  }
})
