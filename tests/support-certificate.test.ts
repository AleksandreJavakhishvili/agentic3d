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
    assert.equal(packet.samples[0].evidence.status, 'infeasible')
    assert.equal(packet.samples[4].evidence.status, 'feasible')
    const pinned = {
      ...args.inertial,
      checkFriction: { sha256: proof.sha256, leanSha256: proof.leanSha256 },
    }
    const replayed = await studio.call('audit_support', {
      ...args,
      summaryOnly: false,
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
