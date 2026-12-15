import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  openStudio,
  supportFrictionSource,
  verifySupportFriction,
  type SupportObservation,
} from '../src/sdk.js'
import { checkFootprintFriction } from '../src/support-friction.js'
import carriage from '../examples/carriage.json' with { type: 'json' }
import orchard from '../examples/orchard.json' with { type: 'json' }

const lean = { skip: !process.env.TEST_LEAN }
function observation(
  sample: number,
  x: number,
  shear: number,
  yaw: number,
  mu = 0.5,
): SupportObservation {
  const polygonXY: [number, number][] = [
    [-12, -9],
    [12, -9],
    [12, 9],
    [-12, 9],
  ]
  const loadXY: [number, number] = [x, 0],
    shearXYN: [number, number] = [shear, 0]
  const result = checkFootprintFriction(polygonXY, loadXY, 1, shearXYN, yaw, mu)
  if (result.status === 'unresolved') assert.fail('Expected evidence')
  const evidence =
    result.status === 'feasible'
      ? { status: result.status, radiusMm: result.radiusMm, contacts: result.contacts }
      : result
  return {
    sample,
    loadXY,
    polygonXY,
    shearXYN,
    normalN: 1,
    yawMomentNmm: yaw,
    staticFriction: mu,
    evidence,
  }
}

test('support evidence validates structure and regenerates only numeric statements', async () => {
  const row = observation(0, 0, 0, 5)
  const packet = { version: 1, axis: 'seconds', unchecked: [], samples: [row] }
  const source = await supportFrictionSource(packet)
  assert.match(source, /theorem supportFriction0 : SupportEvidence.feasible/)
  await assert.rejects(supportFrictionSource({ ...packet, version: 2 }))
  await assert.rejects(supportFrictionSource({ ...packet, samples: [{ ...row, normalN: Infinity }] }))
  await assert.rejects(
    supportFrictionSource({ ...packet, samples: [{ ...row, source: 'example : True := by trivial' }] }),
  )
  await assert.rejects(supportFrictionSource({ ...packet, samples: Array(65).fill(row) }))
})

test(
  'kernel checks loads and exclusions, including mixed shear, an edge and frictionless twist',
  lean,
  async () => {
    const samples = [
      observation(0, 0, 0.49, 0.7),
      observation(1, 0, 0.49, 2),
      observation(2, 12, 0, 4.51),
      observation(3, 0, 0, 1, 0),
      observation(4, 0, 0, 7.5),
    ]
    const good = await verifySupportFriction({ version: 1, axis: 'seconds', unchecked: [], samples })
    assert.equal(good.status, 'verified', JSON.stringify(good))
    assert.equal(good.version, 1)
    async function reject(index: number, alter: (s: SupportObservation) => void) {
      const row = structuredClone(samples[index])
      alter(row)
      const bad = await verifySupportFriction({
        version: 1,
        axis: 'seconds',
        unchecked: [],
        samples: [samples[0], row],
      })
      if (bad.status !== 'rejected') assert.fail(JSON.stringify(bad))
      assert.equal(bad.failedSample, 1)
      assert.equal(bad.failedCheck, 'supportFriction')
    }
    await reject(0, ({ evidence: f }) => {
      if (f.status === 'feasible') f.contacts[0].forceN[0] += 0.01
    })
    await reject(0, ({ evidence: f }) => {
      if (f.status === 'feasible') f.contacts[0].pointXY = [0, 0]
    })
    await reject(0, (s) => (s.staticFriction = 0.25))
    await reject(1, (s) => (s.yawMomentNmm = 0.7))
    await reject(1, ({ evidence: f }) => {
      if ('separator' in f) f.separator.fill(0)
    })
    await reject(2, (s) => (s.loadXY[0] = 11.9))
    await reject(3, (s) => (s.staticFriction = 1))
    await reject(4, (s) => (s.yawMomentNmm = 7.6))
  },
)

test(
  'replay audit exports independently reproducible evidence including rows hidden by summaryOnly',
  lean,
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Force study',
      scene: JSON.parse(JSON.stringify(orchard)),
    })
    const args = {
      revision,
      objects: ['deck'],
      loads: [{ object: 'moon' }],
      planeZ: -2,
      summaryOnly: true,
      replay: { inputs: [{ x: 0, y: 1, ticks: 60 }], ticks: [0, 10, 20, 30, 40, 50, 60] },
      inertial: {
        gravityMmS2: [0, 0, -240] as [number, number, number],
        staticFriction: 0.5,
        checkFriction: true,
      },
    }
    const result = await studio.call('audit_support', args)
    const proof = result.frictionProof
    if (proof?.status !== 'verified') assert.fail(JSON.stringify(proof))
    assert.equal(result.passed, false)
    assert.deepEqual(proof.samples, [10, 20, 30, 40, 50])
    assert.ok(result.timeline.length < proof.samples.length)
    const packet = JSON.parse(await readFile(proof.observations, 'utf8'))
    assert.equal(await readFile(proof.proof, 'utf8'), await supportFrictionSource(packet))
    assert.equal(proof.version, 2)
    assert.equal(packet.version, 2)
    assert.deepEqual(
      packet.motion.frames.map((f: { sample: number }) => f.sample),
      args.replay.ticks,
    )
    const moved = structuredClone(packet)
    moved.motion.frames.at(-1).points[0][1] += 0.01
    const rejected = await verifySupportFriction(moved)
    if (rejected.status !== 'rejected') assert.fail(JSON.stringify(rejected))
    assert.equal(rejected.failedCheck, 'supportMotion')
    assert.equal(rejected.failedSample, 4)
    const missing = structuredClone(packet)
    missing.motion.frames.splice(2, 1)
    await assert.rejects(supportFrictionSource(missing), /support sample/)
    const clock = structuredClone(packet)
    clock.motion.dt *= 2
    assert.equal((await verifySupportFriction(clock)).status, 'rejected')
    assert.equal(packet.samples[0].evidence.status, 'infeasible')
    assert.equal(packet.samples[4].evidence.status, 'feasible')
    const pinned = {
      ...args.inertial,
      checkFriction: { sha256: proof.sha256, leanSha256: proof.leanSha256 },
    }
    const replayed = await studio.call('audit_support', {
      ...args,
      summaryOnly: false,
      replay: { ...args.replay, ticks: [0, 60] },
      maxStep: 10,
      inertial: pinned,
    })
    assert.equal(replayed.frictionProof?.status, 'verified')
    await assert.rejects(
      studio.call('audit_support', { ...args, inertial: { ...pinned, staticFriction: 1 } }),
      /observations SHA-256 mismatch/,
    )
    await assert.rejects(
      studio.call('audit_support', {
        ...args,
        inertial: { ...pinned, checkFriction: { ...pinned.checkFriction, leanSha256: '0'.repeat(64) } },
      }),
      /Lean SHA-256 mismatch/,
    )
    const grip = await studio.call('audit_support', {
      ...args,
      inertial: { ...args.inertial, staticFriction: 1 },
    })
    assert.equal(grip.frictionProof?.status, 'verified')
    assert.equal(grip.passed, true)
    await assert.rejects(
      studio.call('audit_support', {
        ...args,
        inertial: { ...args.inertial, staticFriction: undefined },
      }),
      /requires staticFriction/,
    )
  },
)

test(
  'Lean reconstructs uneven rotor motion before checking unchanged friction evidence',
  lean,
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const times = [0, 0.125, 0.375]
    const keys = times.map((time) => ({ time, value: [0, 0, 180 * time * time] }))
    const scene = {
      ...carriage,
      animation: { duration: 1, loop: false, tracks: [{ target: 'parts.base.rotation', keys }] },
    }
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Rotor',
      scene: JSON.parse(JSON.stringify(scene)),
    })
    const result = await studio.call('audit_support', {
      revision,
      objects: ['left', 'right'],
      planeZ: 0,
      times,
      loads: [{ object: 'base', kg: 1, inertiaKgMm2: [1000, 0, 0, 0, 1000, 0, 0, 0, 2000] }],
      inertial: { gravityMmS2: [0, 0, -1000], staticFriction: 1, checkFriction: true },
    })
    const proof = result.frictionProof
    if (proof?.status !== 'verified') assert.fail(JSON.stringify(proof))
    const packet = JSON.parse(await readFile(proof.observations, 'utf8'))
    assert.ok(Math.abs(packet.samples[0].spinTorqueNmm[2] - 4 * Math.PI) < 1e-9)
    for (const alter of [
      (p: typeof packet) => (p.motion.loads[0].kg *= 2),
      (p: typeof packet) => (p.motion.gravityMmS2[0] = 0.1),
      (p: typeof packet) =>
        p.motion.frames.forEach((f: { points: number[][] }) => (f.points[0][0] += 1)),
      (p: typeof packet) => (p.motion.loads[0].inertiaKgMm2[8] = 1500),
      (p: typeof packet) => (p.motion.frames[2].orientations[0] = [0, 0, 0, 1]),
      (p: typeof packet) => (p.samples[0].spinTorqueNmm[2] = 0),
    ]) {
      const copy = structuredClone(packet)
      alter(copy)
      const bad = await verifySupportFriction(copy)
      if (bad.status !== 'rejected') assert.fail(JSON.stringify(bad))
      assert.equal(bad.failedCheck, 'supportMotion')
    }
    packet.motion.frames[1].orientations[0] = [0, 0, 0, 0]
    await assert.rejects(supportFrictionSource(packet), /orientation/)
  },
)

test(
  'tipping needs a supporting edge and an outward reconstructed moment even near zero',
  lean,
  async () => {
    const row = observation(1, 0, 0, 0, 0)
    const x = 12 + 2e-9
    const packet = {
      version: 2,
      axis: 'seconds',
      unchecked: [],
      motion: {
        gravityMmS2: [0, 0, -1000],
        planeZ: 0,
        loads: [{ object: 'mass', kg: 1 }],
        frames: [0, 1, 2].map((sample) => ({ sample, points: [[x, 0, 1]], orientations: [null] })),
      },
      samples: [
        {
          ...row,
          loadXY: [x, 0],
          spinTorqueNmm: [0, 0, 0],
          evidence: {
            status: 'tipping',
            edgeXY: [
              [12, -9],
              [12, 9],
            ],
          },
        },
      ],
    }
    assert.equal((await verifySupportFriction(packet)).status, 'verified')
    const wider = structuredClone(packet)
    wider.samples[0].polygonXY.splice(2, 0, [13, 0])
    const invalid = await verifySupportFriction(wider)
    if (invalid.status !== 'rejected') assert.fail(JSON.stringify(invalid))
    assert.equal(invalid.failedCheck, 'supportFriction')
    // The reported center is outside, but the true load is on or inside the
    // edge. The change is smaller than the ordinary moment tolerance.
    for (const actual of [12, 12 - 2e-9]) {
      const shifted = structuredClone(packet)
      for (const frame of shifted.motion.frames) frame.points[0][0] = actual
      const result = await verifySupportFriction(shifted)
      if (result.status !== 'rejected') assert.fail(JSON.stringify(result))
      assert.equal(result.failedCheck, 'supportMotion')
    }
  },
)

test(
  'a pinned motion can cross zero compression without inventing a pressure center',
  lean,
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const keys = [16, 16, 16, 15, 12].map((z, i) => ({ time: i / 8, value: [0, 0, z] }))
    const scene = {
      ...carriage,
      animation: { duration: 1, loop: false, tracks: [{ target: 'parts.base.position', keys }] },
    }
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Unloading',
      scene: JSON.parse(JSON.stringify(scene)),
    })
    const args = {
      revision,
      objects: ['left', 'right'],
      planeZ: 0,
      loads: [{ object: 'base', kg: 2 }],
      times: keys.map((k) => k.time),
      inertial: {
        gravityMmS2: [-1, 0, -64] as [number, number, number],
        staticFriction: 1,
        checkFriction: true,
      },
    }
    const result = await studio.call('audit_support', args)
    const proof = result.frictionProof
    if (proof?.status !== 'verified') assert.fail(JSON.stringify(proof))
    assert.equal(result.passed, false)
    assert.deepEqual(
      result.timeline.map((r) => r.reaction?.normalN),
      [0.128, 0, -0.128],
    )
    assert.deepEqual(proof.noCompression, [0.25, 0.375])
    assert.deepEqual(proof.unchecked, [])
    const packet = JSON.parse(await readFile(proof.observations, 'utf8'))
    assert.equal('loadXY' in packet.samples[1], false)
    assert.deepEqual(packet.samples[1].momentAtReferenceNmm, [0, 0.032, 0])
    const replayed = await studio.call('audit_support', {
      ...args,
      inertial: {
        ...args.inertial,
        checkFriction: { sha256: proof.sha256, leanSha256: proof.leanSha256 },
      },
    })
    assert.equal(replayed.frictionProof?.status, 'verified')
    for (const alter of [
      (p: typeof packet) => (p.samples[1].normalN = -1e-12),
      (p: typeof packet) => (p.samples[1].momentAtReferenceNmm[1] = 0),
      (p: typeof packet) => (p.motion.frames[2].points[0][2] -= 1e-12),
      (p: typeof packet) => (p.motion.frames[2].points[0][2] += 1e-12),
    ]) {
      const copy = structuredClone(packet)
      alter(copy)
      const rejected = await verifySupportFriction(copy)
      if (rejected.status !== 'rejected') assert.fail(JSON.stringify(rejected))
      assert.equal(rejected.failedCheck, 'supportMotion')
      assert.equal(rejected.failedSample, 1)
    }
    packet.samples[1].normalN = 1
    await assert.rejects(supportFrictionSource(packet))
  },
)
