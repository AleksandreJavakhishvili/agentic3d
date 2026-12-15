import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { evaluate, openStudio, type JointSolve } from '../src/sdk.js'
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
  await assert.rejects(changed({ motionLimits: undefined }), /motion limits/)
  await assert.rejects(changed({ version: 11 }), /motion limits/)
  await assert.rejects(changed({ motionLimits: { ...motionLimits, maxAngularRadS: -1 } }))
  for (const joint of (data.samples[1] as JointSolve).joints)
    for (const mount of joint.mounts!) mount.center[0] += 1000
  const legacy = await changed({ version: 11, motionLimits: undefined })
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
  assert.equal(c.firstMotionSolve, 1)
  assert.equal(c.motionChecks, 12)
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
    assert.equal(tight.failedSubstep, 2)
  }
  const single = evaluate({ ...rotor, physics: { ...rotor.physics, substeps: 1 } }).scene
  await s.call('replace', {
    base: (await s.call('inspect', {})).revision,
    scene: single,
    label: 'single solve',
  })
  await assert.rejects(
    s.call('simulate', { steps: 2, jointCertificate: { tick: 2, motionLimits } }),
    /at least two solves/,
  )
})
