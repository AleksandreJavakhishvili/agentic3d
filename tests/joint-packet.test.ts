import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { evaluate, openStudio, type JointSolve } from '../src/sdk.js'
import { sha256 } from '../src/digest.js'
import { jointPacket } from '../src/physics/joint-packet.js'
import { jointImpact } from '../examples/joint-stress.js'
import dial from '../examples/dial-catch.json' with { type: 'json' }
import replay from '../examples/replays/dial-catch.json' with { type: 'json' }

test('joint evidence follows player actions between sparse pose samples', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = evaluate({ ...dial, physics: { ...dial.physics, backend: 'native' } }).scene
  const { revision } = await studio.call('replace', { scene, base: 1, label: 'joint replay' })
  const options = { revision, ...replay, stride: 250 }
  const jointCertificate = { tick: 162, throughTick: 163 }
  const { jointCertificate: proof, ...trace } = await studio.call('trace_game', {
    ...options,
    jointCertificate,
  })
  assert.deepEqual(trace, await studio.call('trace_game', options))
  assert.ok(proof)
  assert.equal(proof.status, 'unchecked')
  const raw = await readFile(proof.observations, 'utf8')
  assert.equal(sha256(raw), proof.sha256)
  const packet = JSON.parse(raw)
  assert.equal(packet.inputs[1].ticks, 2)
  const targets = (samples: JointSolve[]) =>
    samples.map((s) => s.joints.find((j) => j.name === 'slide')!.control!.target)
  assert.deepEqual(targets(packet.samples), [0, 0, 0, 0, 20, 20, 20, 20])
  assert.deepEqual(
    packet.clock.map((c: { substep: number }) => c.substep),
    [1, 1, 2, 2, 1, 1, 2, 2],
  )
  const sim = await studio.call('simulate', { revision, steps: 163, jointCertificate })
  assert.ok(sim.jointCertificate)
  const passive = JSON.parse(await readFile(sim.jointCertificate.observations, 'utf8'))
  assert.equal(passive.inputs, undefined)
  assert.ok(targets(passive.samples).every((n) => n === 0))
  function verify(file: string, digest: string) {
    return spawnSync(
      process.execPath,
      ['--import', 'tsx', 'tools/check-joints.ts', '--replay', file, digest, proof!.scene],
      { encoding: 'utf8' },
    )
  }
  if (process.env.TEST_LEAN) {
    const result = verify(proof.observations, proof.sha256)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).sceneReplayed, true)
    const corrupted = structuredClone(packet)
    corrupted.samples[6].bodies[0].after.spin[2] += 1
    const failure = await (await jointPacket(JSON.stringify(corrupted))).report(true)
    assert.equal(failure.status, 'rejected')
    assert.equal(failure.failedTick, 163)
    assert.equal(failure.failedSubstep, 2)
    assert.equal(failure.failedSubdivision, 1)
  }
  packet.inputs[1].action = false
  const altered = JSON.stringify(packet)
  const file = proof.observations + '.altered'
  await writeFile(file, altered)
  const mismatch = verify(file, sha256(altered))
  assert.equal(mismatch.status, 1)
  assert.match(mismatch.stderr, /did not reproduce observations at solve 4 .*tick 163, substep 1/)
  assert.match(mismatch.stderr, /Motor slide target was 20, replay used 0/)
  const gap = structuredClone(packet)
  gap.clock.splice(2, 2)
  gap.samples.splice(2, 2)
  await assert.rejects(jointPacket(JSON.stringify(gap)), /timing/)
  packet.clock[0].tick = 163
  await assert.rejects(jointPacket(JSON.stringify(packet)), /timing/)
  await assert.rejects(
    studio.call('trace_game', { ...options, jointCertificate: { tick: 200 } }),
    /ended before/,
  )
  await assert.rejects(
    studio.call('simulate', { revision, steps: 2, jointCertificate: { tick: 2, throughTick: 1 } }),
    /consecutive/,
  )
  await assert.rejects(
    studio.call('simulate', { revision, steps: 2, backend: 'rapier', jointCertificate: { tick: 1 } }),
    /native joints/,
  )
})

test('a pinned verification survives project changes and distrusts saved Lean and edited files', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    scene: evaluate(dial).scene,
    base: (await studio.call('inspect', {})).revision,
    label: 'Rapier source',
  })
  const { jointCertificate: proof } = await studio.call('simulate', {
    revision,
    steps: 2,
    backend: 'native',
    jointCertificate: { tick: 2 },
  })
  assert.ok(proof)
  const { packetId, sha256: digest } = proof
  const ref = { packetId, sha256: digest, leanSha256: proof.leanSha256 }
  await studio.call('restore', { base: revision, revision: 1, label: 'different project' })
  const before = await studio.call('history', {})
  await writeFile(proof.lean, 'corrupt')
  const result = await studio.call('verify_joints', { ...ref, check: !!process.env.TEST_LEAN })
  assert.equal(result.sceneReplayed, true)
  assert.equal(result.status, process.env.TEST_LEAN ? 'verified' : 'unchecked')
  assert.equal(result.leanSha256, proof.leanSha256)
  assert.equal(await readFile(proof.lean, 'utf8'), 'corrupt')
  await assert.rejects(studio.call('verify_joints', { ...ref, packetId: '../' + packetId }))
  await assert.rejects(
    studio.call('verify_joints', { ...ref, sha256: '0'.repeat(64) }),
    /SHA-256 mismatch/,
  )
  await assert.rejects(
    studio.call('verify_joints', { ...ref, check: false, leanSha256: '0'.repeat(64) }),
    /Regenerated Lean SHA-256 mismatch/,
  )
  await writeFile(proof.scene, '{}')
  await assert.rejects(studio.call('verify_joints', ref), /scene digest mismatch/)
  await writeFile(proof.observations, '{}')
  await assert.rejects(studio.call('verify_joints', ref), /SHA-256 mismatch/)
  assert.deepEqual(await studio.call('history', {}), before)
})

test('an entry impact splits the joint clock inside a regular CCD interval', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = jointImpact({})
  scene.physics!.contactTiming = 'entry'
  const ball = scene.physics!.bodies.ball
  assert.equal(ball.type, 'dynamic')
  ball.ccd = true
  scene.parts!.ball.position = [6.17, 0, 0]
  await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: evaluate(scene).scene,
    label: 'entry clock',
  })
  const { jointCertificate: proof } = await studio.call('simulate', {
    steps: 1,
    jointCertificate: { tick: 1 },
  })
  assert.ok(proof)
  const { packetId, sha256, leanSha256 } = proof
  const result = await studio.call('verify_joints', {
    packetId,
    sha256,
    leanSha256,
    check: !!process.env.TEST_LEAN,
  })
  assert.equal(result.intervalChecks, 3)
  assert.equal(result.status, process.env.TEST_LEAN ? 'verified' : 'unchecked', JSON.stringify(result))
  const data = JSON.parse(await readFile(proof.observations, 'utf8'))
  const [entry, boundary, last] = data.clock
  assert.equal(entry.divisions, 2)
  assert.ok(Math.abs(entry.end - 0.68) < 1e-12)
  assert.equal(boundary.end, 1)
  assert.equal(last.end, 2)
  entry.end += 0.01
  await assert.rejects(jointPacket(JSON.stringify(data)), /duration mismatch/)
})
