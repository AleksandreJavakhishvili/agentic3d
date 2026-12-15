import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { checkContactSource } from '../src/physics/certificate.js'
import { evaluate, openStudio, openPhysics, jointSource, type JointSolve } from '../src/sdk.js'
import { jointPacket } from '../src/physics/joint-packet.js'
import rotor from '../examples/weighted-rotor.json' with { type: 'json' }
import { conflictingMounts } from '../examples/joint-stress.js'

const check = !!process.env.TEST_LEAN
test('pose limits are pinned in joint observations and regenerated equations', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const poseLimits = { maxLinearMm: 1e-7, maxAngularRad: 1e-7 }
  await studio.call('replace', { base: 1, scene: evaluate(rotor).scene, label: 'rotor' })
  const { jointCertificate: proof } = await studio.call('trace_game', {
    inputs: [{ x: 0, y: 0, ticks: 5 }],
    jointCertificate: { tick: 5, poseLimits },
  })
  assert.ok(proof)
  const { packetId, sha256, leanSha256 } = proof
  const result = await studio.call('verify_joints', { packetId, sha256, leanSha256, check })
  assert.equal(result.version, 9)
  assert.equal(result.sceneReplayed, true)
  assert.equal(result.status, check ? 'verified' : 'unchecked')
  assert.equal(result.poseChecks, 12)
  assert.deepEqual(result.poseLimits, poseLimits)
  const packet = JSON.parse(await readFile(proof.observations, 'utf8'))
  const changed = (overrides: object) => jointPacket(JSON.stringify({ ...packet, ...overrides }))
  await assert.rejects(changed({ version: 7 }), /pose limits/)
  await assert.rejects(changed({ poseLimits: undefined }), /pose limits/)
  await assert.rejects(changed({ poseLimits: { ...poseLimits, maxLinearMm: -1 } }))
  const altered = await changed({ poseLimits: { ...poseLimits, maxAngularRad: 0 } })
  assert.notEqual((await altered.report(false)).leanSha256, leanSha256)
})

test(
  'Lean identifies separation, rotation and both kinds of travel overrun',
  { skip: !check },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    for (const kind of ['linear', 'angular', 'axial', 'hinge'] as const) {
      const scene = conflictingMounts(kind === 'hinge' ? 'angular' : kind)
      if (kind === 'hinge')
        scene.physics!.joints!.first = {
          ...scene.physics!.joints!.first,
          type: 'hinge',
          axis: [1, 0, 0],
          limits: [-0.2, 1],
        }
      await studio.call('replace', {
        base: (await studio.call('inspect', {})).revision,
        scene: evaluate(scene).scene,
        label: kind,
      })
      const tick = kind === 'hinge' ? 14 : 3
      const { jointCertificate: p } = await studio.call('simulate', {
        steps: tick,
        jointCertificate: { tick, check, poseLimits: { maxLinearMm: 0.02, maxAngularRad: 0.02 } },
      })
      assert.ok(p)
      assert.equal(p.status, 'rejected', kind)
      assert.equal(p.failedCheck, kind === 'linear' || kind === 'axial' ? 'jointLinear' : 'jointAngular')
      assert.equal(p.failedJoint, 'first')
      assert.equal(p.failedTick, tick)
      assert.equal(p.failedSubstep, 1)
    }
  },
)

test('allowed slider motion does not consume separation tolerance', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = conflictingMounts('axial')
  const slide = scene.physics!.joints!.first
  assert.equal(slide.type, 'slider')
  slide.limits = [-1, 1]
  await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: evaluate(scene).scene,
    label: 'allowed travel',
  })
  const { jointCertificate: p } = await studio.call('simulate', {
    steps: 3,
    jointCertificate: { tick: 3, check, poseLimits: { maxLinearMm: 1e-7, maxAngularRad: 1e-7 } },
  })
  assert.ok(p)
  const { packet } = await jointPacket(await readFile(p.observations, 'utf8'))
  assert.ok(
    packet.samples.some((s) =>
      s.joints.some((j) => j.name === 'first' && Math.abs(j.control!.coordinate) > 0.01),
    ),
  )
  assert.equal(p.status, check ? 'verified' : 'unchecked')
})

test('review preserves observations and can tighten a previous certificate without editing history', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: evaluate(conflictingMounts()).scene,
    label: 'review',
  })
  const { jointCertificate: parent } = await studio.call('simulate', {
    steps: 3,
    jointCertificate: { tick: 3 },
  })
  assert.ok(parent)
  const original = await readFile(parent.observations, 'utf8')
  const loose = { maxLinearMm: 1, maxAngularRad: 0.001 }
  const tight = { ...loose, maxLinearMm: 0.02 }
  const args = { packetId: parent.packetId, sha256: parent.sha256, poseLimits: loose, check }
  await assert.rejects(
    studio.call('review_joints', { ...args, sha256: '0'.repeat(64) }),
    /Observation SHA-256 mismatch/,
  )
  const { certificate: first } = await studio.call('review_joints', args)
  assert.equal(first.status, check ? 'verified' : 'unchecked')
  const {
    certificate: second,
    manifest,
    review,
  } = await studio.call('review_joints', {
    packetId: first.packetId,
    sha256: first.sha256,
    poseLimits: tight,
    check,
  })
  assert.equal(second.status, check ? 'rejected' : 'unchecked')
  if (second.status === 'rejected') assert.equal(second.failedCheck, 'jointLinear')
  assert.equal(second.sceneReplayed, false)
  assert.deepEqual(review.parent.poseLimits, loose)
  assert.deepEqual(review.candidate.poseLimits, tight)
  assert.deepEqual(JSON.parse(await readFile(manifest, 'utf8')), review)
  assert.notEqual(first.leanSha256, second.leanSha256)
  assert.equal(await readFile(parent.observations, 'utf8'), original)
  assert.deepEqual(JSON.parse(await readFile(second.observations, 'utf8')), {
    ...JSON.parse(original),
    version: 9,
    poseLimits: tight,
  })
  const replay = await studio.call('verify_joints', {
    packetId: second.packetId,
    sha256: second.sha256,
    leanSha256: second.leanSha256,
    check: false,
  })
  assert.equal(replay.sceneReplayed, true)
  assert.equal((await studio.call('inspect', {})).revision, revision)
  await writeFile(parent.scene, '{}')
  await assert.rejects(studio.call('review_joints', args), /scene digest mismatch/)
})

test(
  'slider bounds survive rounded travel and compare exact distances at both stops',
  { skip: !check },
  async () => {
    const samples: JointSolve[] = []
    const world = await openPhysics(evaluate(conflictingMounts('axial')), {
      onJointSolve: (s) => samples.push(s),
    })
    try {
      world.step()
    } finally {
      world.free()
    }
    const sample = samples[0]
    const slide = sample.joints.find((j) => j.type === 'slider')!
    assert.equal(slide.control!.coordinate, 0)
    // The displacement is smaller than the independent geometry check's 1e-8 mm tolerance.
    const delta = 2 ** -28
    slide.mounts![0].center[0] += delta
    slide.armA[0] -= delta
    const bounds = { maxLinearMm: 1e-10, maxAngularRad: 0 }
    const legacy = await jointSource([sample], 8, bounds)
    assert.equal((await checkContactSource(legacy)).status, 'verified')
    const result = await checkContactSource(await jointSource([sample], 9, bounds))
    assert.equal(result.status, 'rejected')
    assert.equal(result.failedCheck, 'jointLinear')

    // Exercise the segment predicate alone with a deliberately non-unit frame.
    // The rotated axis is (3,4,0). At either end a 12-unit overrun and a
    // 5-unit perpendicular displacement give distance 13.
    const source = await jointSource([sample], 9, { ...bounds, maxLinearMm: delta })
    const edges = `
private def startMount : Joint.Mount :=
  ⟨⟨0,0,0⟩, ⟨⟨0,0,0⟩,1⟩, ⟨0,0,0⟩, ⟨⟨0,0,1⟩,2⟩⟩
private def checkSegment (x y radius : Int) :=
  Joint.segmentBound 1 radius (-3) 3 startMount { startMount with center := ⟨x,y,0⟩ }
example : checkSegment 13 9 13 = true := by decide +kernel
example : checkSegment 13 9 12 = false := by decide +kernel
example : checkSegment (-5) (-15) 13 = true := by decide +kernel
example : checkSegment (-5) (-15) 12 = false := by decide +kernel
example : checkSegment 4 (-3) 5 = true := by decide +kernel
example : checkSegment 4 (-3) 4 = false := by decide +kernel
example : checkSegment 0 0 0 = true := by decide +kernel
`
    const exact = await checkContactSource(source + edges)
    assert.equal(exact.status, 'verified', JSON.stringify(exact))
  },
)
