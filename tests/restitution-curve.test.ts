import './isolated.js'
import { checkContactSource, contactCertificate, contactSource } from '../src/physics/certificate.js'
import measured from '../benchmarks/restitution/measured.json' with { type: 'json' }
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import example from '../examples/glancing.json' with { type: 'json' }
import { simulate } from '../src/physics.js'
import { evaluate, openStudio, sceneSchema } from '../src/sdk.js'

const curve = [
  { speedMmS: 100, restitution: 0.8 },
  { speedMmS: 300, restitution: 0.4 },
]
const dt = 0.001

function impact(shape: string, speed: number, restitutionCurve: unknown = curve, spin = 0) {
  return {
    ...example,
    parts: {
      body: { shape, dimensions: [10, 10, 10], position: [0, 0, 5], material: 'blue' },
      floor: { shape: 'box', dimensions: [100, 100, 2], position: [0, 0, -1], material: 'amber' },
    },
    physics: {
      backend: 'native',
      dt,
      gravity: [0, 0, 0],
      substeps: 1,
      bodies: {
        body: {
          type: 'dynamic',
          shape,
          friction: 0,
          restitutionCurve,
          // Tangential motion alone exceeds the last knot.
          velocity: [400, 0, -speed],
          angularVelocity: [spin, 0, 0],
        },
        floor: { type: 'fixed', shape: 'box', friction: 0, restitution: 0.2 },
      },
    },
  }
}

function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `expected ${expected}, got ${actual}`)
}

async function run(studio: ReturnType<typeof openStudio>, input: ReturnType<typeof impact>) {
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Restitution curve',
    scene: sceneSchema.parse(input),
  })
  const { frames, certificate } = await studio.call('simulate', {
    revision,
    steps: 2,
    stride: 1,
    certificate: { tick: 1, pair: ['body', 'floor'] },
  })
  assert.ok(certificate)
  const { samples } = JSON.parse(await readFile(certificate.observations, 'utf8'))
  assert.ok(samples.length > 0)
  // Measure free flight after the collision, excluding penetration correction.
  const rebound = (frames[2].transforms.body[14] - frames[1].transforms.body[14]) / dt
  return { samples, rebound, revision }
}

for (const shape of ['sphere', 'box', 'cylinder']) {
  test(`native ${shape} clamps and interpolates normal speed before averaging with the floor`, async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    for (const [speed, expected] of [
      [50, 0.5],
      [150, 0.45],
      [350, 0.3],
    ]) {
      const { rebound, samples } = await run(studio, impact(shape, speed))
      near(rebound, speed * expected)
      for (const sample of samples) near(sample.restitution, expected)
    }
  })
}

test('each spinning box contact combines both curves at its own incoming speed', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const input = impact('box', 200, curve, 10)
  Object.assign(input.physics.bodies.floor, {
    restitutionCurve: [
      { speedMmS: 0, restitution: 0 },
      { speedMmS: 200, restitution: 0.4 },
      { speedMmS: 300, restitution: 1 },
    ],
  })
  const { samples } = await run(studio, input)
  const speeds: number[] = []
  for (const sample of samples) {
    const normal = (v: number[]) => v.reduce((sum, x, i) => sum + x * sample.normal[i], 0)
    const speed = -normal(sample.before)
    speeds.push(speed)
    assert.ok(speed > 100 && speed < 300)
    const body = 0.8 - (speed - 100) * 0.002
    const floor = speed <= 200 ? speed * 0.002 : 0.4 + (speed - 200) * 0.006
    const expected = (body + floor) / 2
    near(sample.restitution, expected)
    near(normal(sample.after), speed * expected)
  }
  assert.ok(Math.min(...speeds) < 180 && Math.max(...speeds) > 220)
})

test('Rapier rejects curves both in the scene and as a simulation override', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const input = impact('sphere', 200)
  const { revision } = await run(studio, input)
  const error = /native|restitutionCurve|restitution curve/i
  await assert.rejects(studio.call('simulate', { revision, steps: 1, backend: 'rapier' }), error)
  input.physics.backend = 'rapier'
  await assert.rejects(async () => {
    const replaced = await studio.call('replace', {
      base: revision,
      label: 'Unsupported curve',
      scene: sceneSchema.parse(input),
    })
    await studio.call('simulate', { revision: replaced.revision, steps: 1 })
  }, error)
})

test('curve validation accepts inclusive boundaries and rejects invalid knot counts and values', () => {
  const knots = Array.from({ length: 32 }, (_, speedMmS) => ({ speedMmS, restitution: speedMmS / 31 }))
  sceneSchema.parse(impact('sphere', 200, knots))
  for (const invalid of [
    [],
    [curve[0]],
    [...knots, { speedMmS: 32, restitution: 1 }],
    [curve[0], curve[0]],
    [curve[1], curve[0]],
    [{ speedMmS: -1, restitution: 0.5 }, curve[1]],
    [curve[0], { speedMmS: 300, restitution: -0.01 }],
    [curve[0], { speedMmS: 300, restitution: 1.01 }],
    [curve[0], { speedMmS: 300 }],
  ]) {
    assert.equal(
      sceneSchema.safeParse(impact('sphere', 200, invalid)).success,
      false,
      JSON.stringify(invalid),
    )
  }
})

test('normal calibration fits only training trials and bounds endpoint coefficients', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const row = (id: string, speedMmS: number, restitution: number) => ({ id, speedMmS, restitution })
  const fit = [row('a', 10, 1), row('b', 20, 1), row('c', 30, 0)]
  const holdout = [row('d', 5, 0), row('e', 40, 1)]
  const report = await studio.call('calibrate_restitution', { fit, holdout })
  // Fixing the left endpoint at one moves the optimal right endpoint to 0.2.
  near(report.restitutionCurve[0].restitution, 1)
  near(report.restitutionCurve[1].restitution, 0.2)
  near(report.restitution, 2 / 3)
  assert.deepEqual(report.outsideFitSpeeds, ['d', 'e'])
  near(report.linear.holdout.observations[1].predicted, 0.2)
  const changed = await studio.call('calibrate_restitution', { fit, holdout: [row('f', 10, 0.42)] })
  assert.deepEqual(changed.restitutionCurve, report.restitutionCurve)
  assert.notEqual(changed.inputSha256, report.inputSha256)
  await assert.rejects(studio.call('calibrate_restitution', { fit, holdout: [fit[1]] }), /distinct/)
  await assert.rejects(
    studio.call('calibrate_restitution', { fit: fit.map((r) => ({ ...r, speedMmS: 1 })), holdout }),
    /distinct/,
  )
})

test('measured ball holdout matches full native scene rebound and beats the constant model', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const report = await studio.call('calibrate_restitution', measured)
  assert.deepEqual(report.outsideFitSpeeds, [])
  near(report.constant.holdout.rmsCoefficientError, 0.087363889)
  near(report.linear.holdout.rmsCoefficientError, 0.052353317)
  assert.equal(measured.holdout.length, 15)
  for (const [i, row] of measured.holdout.entries()) {
    const input = impact('sphere', row.speedMmS, report.restitutionCurve)
    // Back up one step to first touch. Size is arbitrary for central rebound.
    input.parts.body.position = [0, 0, 5 + dt * row.speedMmS - 0.001]
    input.physics.bodies.body.velocity = [0, 0, -row.speedMmS]
    Object.assign(input.physics.bodies.floor, { restitutionCurve: report.restitutionCurve })
    const { rebound, samples } = await run(studio, input)
    const expected = report.linear.holdout.observations[i].predicted
    near(rebound, expected * row.speedMmS)
    near(samples[0].restitution, expected)
  }
})

test('each of nine measured balls improves when held out in turn', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const all = measured.fit.concat(measured.holdout)
  const ball = (x: (typeof all)[number]) => x.id.split('-')[0]
  const ids = new Set(all.map(ball))
  assert.equal(ids.size, 9)
  for (const id of ids) {
    const result = await studio.call('calibrate_restitution', {
      fit: all.filter((x) => ball(x) !== id),
      holdout: all.filter((x) => ball(x) === id),
    })
    assert.equal(result.linear.holdout.observations.length, 5)
    assert.ok(
      result.linear.holdout.rmsCoefficientError < result.constant.holdout.rmsCoefficientError,
      id,
    )
  }
})

test('material replay checks a rotating manifold and rejects altered pair properties', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const input = impact('box', 200, curve, 10)
  Object.assign(input.physics.bodies.floor, {
    restitutionCurve: [
      { speedMmS: 0, restitution: 0.2 },
      { speedMmS: 300, restitution: 0.8 },
    ],
  })
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Verify curves',
    scene: sceneSchema.parse(input),
  })
  const check = !!process.env.TEST_LEAN
  const out = await studio.call('simulate', {
    steps: 1,
    revision,
    certificate: { tick: 1, check, formulas: [{ name: 'bound', expression: 'restitution <= 1' }] },
  })
  const cert = out.certificate!
  assert.equal(cert.status, check ? 'verified' : 'unchecked', JSON.stringify(cert))
  assert.equal(cert.materialChecks, cert.points)
  assert.ok(cert.points > 1)
  const data = await readFile(cert.observations, 'utf8')
  const packet = JSON.parse(data)
  assert.equal(packet.version, 17)
  assert.equal(packet.filter.materials, true)
  assert.deepEqual(packet.materials.body.restitutionCurve, curve)
  assert.equal((await contactSource(data)).source, await readFile(cert.lean, 'utf8'))
  delete packet.materials.floor
  await assert.rejects(contactSource(JSON.stringify(packet)), /exactly the materials/)
  if (!check) return
  for (const field of ['friction', 'curve', 'scalar']) {
    const altered = JSON.parse(data)
    if (field === 'friction') altered.materials.body.friction = 0.25
    if (field === 'curve') altered.materials.floor.restitutionCurve[1].restitution = 0.4
    if (field === 'scalar') delete altered.materials.body.restitutionCurve
    const replay = await contactSource(JSON.stringify(altered))
    const rejected = await checkContactSource(replay.source, replay.formulaChecks)
    assert.equal(rejected.status, 'rejected', JSON.stringify({ field, rejected }))
    if (rejected.status === 'rejected') assert.equal(rejected.failedCheck, 'material')
  }
})

test('Lean checks endpoints, interpolation and scalar material averaging', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const check = !!process.env.TEST_LEAN
  const long = Array.from({ length: 32 }, (_, i) => ({
    speedMmS: 10 * (i + 1),
    restitution: 1 - i / 32,
  }))
  for (const speed of [5, 100, 315, 350]) {
    const scene = sceneSchema.parse(impact('sphere', speed, long))
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Endpoint',
      scene,
    })
    const { certificate } = await studio.call('simulate', {
      revision,
      steps: 1,
      certificate: { tick: 1, check, balances: 'inertia' },
    })
    assert.equal(certificate?.status, check ? 'verified' : 'unchecked', JSON.stringify(certificate))
    assert.equal(certificate?.materialChecks, 1)
  }
  const scalar = sceneSchema.parse(example)
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Scalar',
    scene: scalar,
  })
  const { certificate } = await studio.call('simulate', {
    revision,
    steps: 1,
    certificate: { tick: 1, check, materials: true, sweeps: true },
  })
  assert.equal(certificate?.status, check ? 'verified' : 'unchecked', JSON.stringify(certificate))
  assert.equal(certificate?.materialChecks, 1)
})

test('native material and exact formula digests match the shared platform fixture', async () => {
  const scene = sceneSchema.parse(impact('sphere', 200))
  // Fix the revision independently of the local workspace. The midpoint
  // gives e = (0.6 + 0.2)/2, hence an 80 mm/s normal rebound.
  const capture = contactCertificate(
    {
      tick: 1,
      formulas: [
        { name: 'rebound', expression: 'abs(after.n - exact(80.0) * mm_s) <= exact(0.00000001) * mm_s' },
      ],
    },
    1,
  )
  await simulate(evaluate(scene), 1, 1, capture.probes)
  const packet = capture.serialize(1, scene)
  const info = await contactSource(packet)
  assert.deepEqual(
    [info.sha256, info.leanSha256],
    [
      '939eacecd64db7a6f18f055cbe2f2cb64422cbb3e125c77e1f595939807fbbdd',
      'f4ac58fe3e695ebfdd861bf3bb22fa9314422932f1cd9edd417af4ed31087178',
    ],
    packet,
  )
  if (process.env.TEST_LEAN) {
    const result = await checkContactSource(info.source, info.formulaChecks)
    assert.equal(result.status, 'verified', JSON.stringify(result))
  }
})
