import './isolated.js'
import rotorBalance from '../examples/rotor-balance.json' with { type: 'json' }
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rigidWasmFile } from '../src/portable/files.js'
import { verifySupportFriction, openStudio, glb, evaluate, auditGlbSupport } from '../src/sdk.js'
import carriage from '../examples/carriage.json' with { type: 'json' }
import orchard from '../examples/orchard.json' with { type: 'json' }

async function load(t: { after: (fn: () => void) => void }, scene: unknown) {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Balance',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  return { studio, revision }
}
const args = {
  objects: ['left', 'right'],
  loads: [
    { object: 'base', kg: 2 },
    { object: 'payload', kg: 3 },
  ],
  planeZ: 0,
  minMargin: 2,
  times: [0, 1, 2, 3, 4],
}
test('a moving child crosses a support edge between passing endpoints', async (t) => {
  const { studio, revision } = await load(t, carriage)
  const report = await studio.call('audit_support', args)
  assert.equal(report.totalKg, 5)
  assert.equal(report.firstFailure, 2)
  assert.equal(report.lowestMarginSample, 2)
  assert.equal(report.failures, 1)
  assert.deepEqual(report.timeline[2].failures, ['margin'])
  assert.equal(report.timeline[2].marginMm, -6)
  const [x, y, z] = report.timeline[2].centerMm
  assert.deepEqual([x, y], [18, 0])
  assert.ok(Math.abs(z - 14.3) < 1e-10)
  const compact = await studio.call('audit_support', { ...args, summaryOnly: true })
  assert.equal(compact.sampleCount, 5)
  assert.deepEqual(compact.timeline, [report.timeline[2]])
  const wide = await studio.call('audit_support', {
    ...args,
    changes: { parts: { right: { position: [19, 0, 2.5] } } },
  })
  assert.equal(wide.passed, true)
  assert.equal(wide.timeline[2].marginMm, 3)
  assert.equal((await studio.call('inspect', {})).revision, revision)
})
test('load offsets rotate in local millimetres and partial contact never hides penetration', async (t) => {
  const { studio } = await load(t, carriage)
  const options = {
    ...args,
    times: [0],
    loads: [{ object: 'near', kg: 1, centerMm: [0, 0, 8] as [number, number, number] }],
  }
  const r = await studio.call('audit_support', options)
  assert.ok(Math.abs(r.timeline[0].centerMm[0] - 8) < 1e-10)
  const bad = await studio.call('audit_support', {
    ...options,
    minContacts: 1,
    changes: { parts: { right: { position: [10, 0, 2] }, left: { position: [-10, 0, 3] } } },
  })
  assert.equal(bad.firstFailure, 0)
  assert.equal(bad.lowestMarginSample, null)
  assert.deepEqual(bad.timeline[0].failures, ['penetration', 'contacts', 'noArea'])
  await assert.rejects(studio.call('audit_support', { ...args, loads: [{ object: 'base' }] }), /kg/)
  await assert.rejects(
    studio.call('audit_support', { ...args, loads: [args.loads[0], args.loads[0]] }),
    /Duplicate/,
  )
  await assert.rejects(studio.call('audit_support', { ...args, times: [1, 1] }), /increasing/)
})
for (const backend of ['native', 'rapier'] as const)
  test(backend + ' mass follows motion and recorded gameplay', async (t) => {
    const { studio } = await load(t, { ...orchard, physics: { ...orchard.physics, backend } })
    const options = { objects: ['deck'], planeZ: -2, loads: [{ object: 'moon' }] }
    const rest = await studio.call('audit_support', { ...options, times: [0, 0.1] })
    assert.equal(rest.totalKg, 1)
    assert.equal(rest.passed, true)
    const recorded = await studio.call('audit_support', {
      ...options,
      replay: { inputs: [{ x: 0, y: 1, ticks: 60 }], ticks: [0, 60] },
    })
    const inertial = { gravityMmS2: [0, 0, -240] as [number, number, number] }
    const replay = { inputs: [{ x: 0, y: 1, ticks: 60 }], ticks: [0, 10, 20] }
    const measured = await studio.call('audit_support', { ...options, replay, inertial })
    const poses = await studio.call('audit_support', { ...options, replay })
    const [a, b, c] = poses.timeline.map((r) => r.centerMm)
    const ay = (a[1] - 2 * b[1] + c[1]) / (10 * orchard.physics.dt) ** 2
    assert.ok(Math.abs(ay) > 1)
    assert.equal(measured.timeline[0].sample, 10)
    assert.ok(Math.abs(measured.timeline[0].reaction!.shearN - Math.abs(ay) / 1000) < 1e-5)
    await assert.rejects(
      studio.call('audit_support', { ...options, times: [0, 0.001, 0.1], inertial }),
      /align/,
    )
    assert.equal(recorded.axis, 'tick')
    assert.deepEqual(recorded.timeline[0].centerMm, rest.timeline[0].centerMm)
    assert.ok(recorded.timeline[1].centerMm[1] > rest.timeline[0].centerMm[1])
  })
test(
  'offline support review preserves every sample in compact mode',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const { chromium } = await import('playwright-core')
    const { pathToFileURL } = await import('node:url')
    const { studio } = await load(t, carriage)
    const report = await studio.call('audit_support', {
      ...args,
      times: Array.from({ length: 121 }, (_, i) => i / 30),
      summaryOnly: true,
      review: true,
    })
    assert.equal(report.lowestMarginSample, 2)
    assert.equal(report.timeline.length, 2)
    const browser = await chromium.launch({ channel: 'chrome' })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 840 } })
    await page.goto(pathToFileURL(report.review!).href)
    assert.equal(await page.locator('#status').innerText(), 'Passed')
    await page.locator('#first').click()
    assert.equal(await page.locator('#status').innerText(), 'Failed')
    assert.ok(
      (await page.locator('#time').innerText()).startsWith(String(report.firstFailure) + ' seconds'),
    )
    await page.locator('#worst').click()
    assert.match(await page.locator('#margin').innerText(), /-6.000 mm/)
    await page.getByRole('slider').press('End')
    assert.equal(await page.locator('#status').innerText(), 'Passed')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    const braking = await studio.call('audit_support', {
      ...args,
      times: [2],
      review: true,
      equilibrium: { effectiveGravityMmS2: [-5000, 0, -10000], staticFriction: 0.4 },
    })
    const row = braking.timeline[0]
    assert.ok(Math.abs(row.loadXY![0] - 10.85) < 1e-9)
    assert.deepEqual(row.failures, ['margin', 'sliding'])
    await page.goto(pathToFileURL(braking.review!).href)
    assert.match(await page.locator('#detail').innerText(), /57.500 N mm.*Insufficient static friction/)
    assert.match(await page.locator('#margin').innerText(), /1.150 mm/)
    const twist = await studio.call('audit_support', { ...twistingLoad(0.5), review: true })
    await page.goto(pathToFileURL(twist.review!).href)
    assert.match(await page.locator('#detail').innerText(), /Insufficient friction for shear and twist/)
    const grip = await studio.call('audit_support', { ...twistingLoad(1), review: true })
    await page.goto(pathToFileURL(grip.review!).href)
    assert.match(await page.locator('#detail').innerText(), /Combined friction check passed/)
    if (process.env.TEST_LEAN) {
      const rotor = await load(t, rotorBalance)
      const study = await rotor.studio.call('audit_support', {
        objects: ['base'],
        planeZ: 0,
        times: [0, 0.15],
        maxStep: 0.025,
        loads: [
          { object: 'base', kg: 1 },
          { object: 'shaft', inertiaKgMm2: 'fitted' },
        ],
        inertial: { gravityMmS2: [0, 0, -9810], staticFriction: 1, checkFriction: true },
        review: true,
        summaryOnly: true,
      })
      await page.goto(pathToFileURL(study.review!).href)
      assert.equal(await page.locator('#status').innerText(), 'Failed')
      assert.equal(await page.locator('#proof').innerText(), 'Lean verified tipping')
      await page.getByRole('slider').press('ArrowRight')
      await page.getByRole('slider').press('ArrowRight')
      assert.equal(await page.locator('#status').innerText(), 'Passed')
      assert.equal(await page.locator('#proof').innerText(), 'Lean verified contact evidence')
    }
    const { scene, times } = acceleratingPair(true)
    const falling = await load(t, scene)
    const result = await falling.studio.call('audit_support', {
      ...pairAudit,
      times,
      review: true,
      inertial: { ...pairAudit.inertial, checkFriction: Boolean(process.env.TEST_LEAN) },
    })
    await page.goto(pathToFileURL(result.review!).href)
    assert.match(await page.locator('#margin').innerText(), /No compression/)
    if (process.env.TEST_LEAN)
      assert.equal(await page.locator('#proof').innerText(), 'Lean verified zero normal load')
    assert.equal(await page.locator('#worst').isDisabled(), true)
    assert.equal(await page.locator('#status').innerText(), 'Failed')
  },
)

test('quasi-static load transfer separates slip, tipping and a design margin', async (t) => {
  const { studio } = await load(t, carriage)
  // The footprint spans ±12 by ±9 mm. The resultant acts 20 mm above it.
  const check = (
    effectiveGravityMmS2: [number, number, number],
    staticFriction?: number,
    minMargin = 0,
  ) =>
    studio.call('audit_support', {
      ...args,
      times: [0],
      minMargin,
      loads: [{ object: 'base', kg: 2, centerMm: [0, 0, 13.5] }],
      equilibrium: { effectiveGravityMmS2, staticFriction },
    })
  const grip = await check([3000, -4000, -10000], 0.5)
  assert.equal(grip.passed, true)
  assert.equal(grip.equilibrium!.normalN, 20)
  assert.equal(grip.equilibrium!.shearN, 10)
  assert.equal(grip.equilibrium!.requiredFriction, 0.5)
  const row = grip.timeline[0]
  assert.deepEqual(row.centerMm, [0, 0, 20])
  assert.deepEqual(row.loadXY, [6, -8])
  // About the -Y edge, restoring torque is 20 N * 9 mm minus 8 N * 20 mm.
  assert.equal(row.edgeMomentNmm, 20)
  const slip = await check([3000, -4000, -10000], 0.49)
  assert.deepEqual(slip.timeline[0].failures, ['sliding'])
  assert.equal(slip.passed, false)
  const tip = await check([-7000, 0, -10000], 0.8)
  assert.deepEqual(tip.timeline[0].failures, ['margin'])
  assert.equal(tip.timeline[0].edgeMomentNmm, -40)
  const edge = await check([6000, 0, -10000])
  assert.equal(edge.equilibrium!.sliding, null)
  assert.equal(edge.timeline[0].edgeMomentNmm, 0)
  assert.equal(edge.passed, true)
  assert.equal((await check([6000, 0, -10000], 1, 0.01)).passed, false)
  await assert.rejects(check([0, 0, 0]))
  await assert.rejects(check([0, 0, 1]))
  await assert.rejects(check([0, 0, -1], -1))
  await assert.rejects(check([Number.MAX_VALUE, 0, -1]), /Invalid equilibrium/)
})

test('limiting moment matches independent torques on a rotated elevated support', async (t) => {
  const block = { shape: 'box', material: 'ink', dimensions: [2, 2, 2] }
  const { studio } = await load(t, {
    ...carriage,
    animation: undefined,
    parts: {
      pad: { ...block, dimensions: [20, 10, 2], position: [30, -20, 8], rotation: [0, 0, 30] },
      a: { ...block, position: [31, -21, 11] },
      b: { ...block, position: [27, -18, 20] },
    },
  })
  for (let i = 0; i < 24; i++) {
    const angle = (i * Math.PI) / 12
    const ax = 8 * Math.cos(angle),
      ay = 8 * Math.sin(angle)
    const result = await studio.call('audit_support', {
      objects: ['pad'],
      planeZ: 7,
      loads: [
        { object: 'a', kg: 2 },
        { object: 'b', kg: 1 },
      ],
      equilibrium: { effectiveGravityMmS2: [ax * 1000, ay * 1000, -10000] },
    })
    // Sum each mass's torque independently around all four edges.
    const moments = [0, 1, 2, 3].map((k) => {
      const normal = Math.PI / 6 + (k * Math.PI) / 2
      const nx = Math.cos(normal),
        ny = Math.sin(normal),
        half = k % 2 ? 5 : 10
      const torque = (x: number, y: number, h: number) =>
        10 * (half - x * nx - y * ny) - h * (nx * ax + ny * ay)
      return 2 * torque(1, -1, 4) + torque(-3, 2, 13)
    })
    assert.ok(Math.abs(result.timeline[0].edgeMomentNmm! - Math.min(...moments)) < 1e-8)
  }
})

function acceleratingPair(vertical = false) {
  const block = { shape: 'box', material: 'ink', dimensions: [1, 1, 1] }
  const times = [0, 0.125, 0.375, 0.5, 0.75]
  const tracks = ['low', 'high'].map((name, i) => ({
    target: 'parts.' + name + '.position',
    keys: times.map((time) => {
      const shift = (time - 0.375) ** 2 * 32
      return {
        time,
        value: [vertical ? 0 : i ? -shift : shift, i ? -1 : 1, (i ? 22 : 6) - (vertical ? shift : 0)],
      }
    }),
  }))
  return {
    times,
    scene: {
      ...carriage,
      parts: {
        pad: { ...block, dimensions: [12, 20, 2], position: [0, 0, 3] },
        low: { ...block, position: tracks[0].keys[0].value },
        high: { ...block, position: tracks[1].keys[0].value },
      },
      animation: { duration: 1, loop: false, tracks },
    },
  }
}
const pairAudit = {
  planeZ: 2,
  objects: ['pad'],
  loads: [
    { object: 'low', kg: 1 },
    { object: 'high', kg: 1 },
  ],
  inertial: { gravityMmS2: [0, 0, -64] as [number, number, number], staticFriction: 0.5 },
}

test('opposite accelerations cause tipping with stationary combined center and zero net shear', async (t) => {
  const { scene, times } = acceleratingPair()
  const { studio } = await load(t, scene)
  const staticCheck = await studio.call('audit_support', { ...pairAudit, times, inertial: undefined })
  assert.equal(staticCheck.passed, true)
  const result = await studio.call('audit_support', { ...pairAudit, times })
  assert.equal(result.inputSampleCount, 5)
  assert.equal(result.sampleCount, 3)
  assert.deepEqual(
    result.timeline.map((r) => r.sample),
    times.slice(1, -1),
  )
  assert.equal(result.firstFailure, 0.125)
  for (const row of result.timeline) {
    assert.deepEqual(row.centerMm, [0, 0, 14])
    assert.deepEqual(row.failures, ['margin'])
    assert.equal(row.reaction!.normalN, 0.128)
    assert.equal(row.reaction!.shearN, 0)
    assert.equal(row.reaction!.yawMomentNmm, -0.128)
    // Horizontal reactions at 4 and 20 mm create a couple of 1.024 N mm.
    assert.ok(Math.abs(row.loadXY![0] - 8) < 1e-10)
    assert.ok(Math.abs(row.edgeMomentNmm! + 0.256) < 1e-10)
    assert.deepEqual(row.limitingEdgeXY, [
      [6, -10],
      [6, 10],
    ])
  }
  if (process.env.TEST_LEAN) {
    const checked = await studio.call('audit_support', {
      ...pairAudit,
      times,
      summaryOnly: true,
      inertial: { ...pairAudit.inertial, staticFriction: 0, checkFriction: true },
    })
    assert.equal(checked.passed, false)
    assert.equal(checked.frictionProof?.status, 'verified')
    assert.deepEqual(checked.frictionProof?.tipping, times.slice(1, -1))
    assert.deepEqual(checked.frictionProof?.unchecked, [])
  }
  await assert.rejects(studio.call('audit_support', { ...pairAudit, times: [0, 0.5] }), /three samples/)
  await assert.rejects(
    studio.call('audit_support', {
      ...pairAudit,
      times,
      equilibrium: { effectiveGravityMmS2: [0, 0, -64] },
    }),
    /Choose inertial/,
  )
})

test('free fall has no compressive reaction or defined pressure center', async (t) => {
  const { scene, times } = acceleratingPair(true)
  const { studio } = await load(t, scene)
  const result = await studio.call('audit_support', { ...pairAudit, times, summaryOnly: true })
  assert.equal(result.failures, 3)
  assert.equal(result.lowestMarginSample, null)
  assert.equal(result.timeline.length, 1)
  const row = result.timeline[0]
  assert.deepEqual(row.failures, ['noCompression'])
  assert.equal(row.reaction!.normalN, 0)
  assert.equal(row.reaction!.requiredFriction, null)
  assert.equal(row.marginMm, null)
  assert.equal(row.loadXY, null)
  assert.equal(row.edgeMomentNmm, null)
  if (process.env.TEST_LEAN) {
    const proof = (
      await studio.call('audit_support', {
        ...pairAudit,
        times,
        inertial: { ...pairAudit.inertial, checkFriction: true },
      })
    ).frictionProof
    assert.equal(proof?.status, 'verified')
    assert.deepEqual(proof?.noCompression, times.slice(1, -1))
    assert.deepEqual(proof?.unchecked, [])
  }
})

test('missing support area leaves positive reactions unchecked', async (t) => {
  const { scene, times } = acceleratingPair()
  const { studio } = await load(t, scene)
  const detached = { ...pairAudit, planeZ: 0, times }
  const checked = await studio.call('audit_support', {
    ...detached,
    inertial: { ...pairAudit.inertial, checkFriction: true },
  })
  assert.equal(checked.passed, false)
  assert.deepEqual(checked.frictionProof, {
    status: 'noEvidence',
    noCompression: [],
    tipping: [],
    unchecked: times.slice(1, -1),
    samples: [],
  })
  await assert.rejects(
    studio.call('audit_support', {
      ...detached,
      inertial: { ...pairAudit.inertial, checkFriction: { sha256: '0'.repeat(64) } },
    }),
    /No support evidence/,
  )
})

const spinningAudit = {
  objects: ['left', 'right'],
  planeZ: 0,
  times: [0, 0.25, 0.75],
  inertial: { gravityMmS2: [0, 0, -1000] as [number, number, number] },
}
function rotorTrack(angles: number[]) {
  const keys = angles.map((angle, i) => ({ time: spinningAudit.times[i], value: [0, angle, 0] }))
  return {
    ...carriage,
    animation: { duration: 1, loop: false, tracks: [{ target: 'parts.base.rotation', keys }] },
  }
}

test('authored turns cannot alias into an apparently stationary load', async (t) => {
  const { studio } = await load(t, rotorTrack([360, 0, 0]))
  const loads = [{ object: 'base', kg: 1, inertiaKgMm2: [2000, 0, 0, 0, 3000, 0, 0, 0, 4000] }]
  const options = { ...spinningAudit, loads }
  await assert.rejects(studio.call('audit_support', options), /half-turn.*base.*maxStep/)
  const report = await studio.call('audit_support', { ...options, maxStep: 0.0625 })
  assert.equal(report.inputSampleCount, 13)
  assert.equal(report.firstFailure, 0.25)
  assert.equal(report.passed, false)
  assert.ok(Math.abs(report.timeline[3].reaction!.spinTorqueNmm![1] - 384 * Math.PI) < 1e-8)
  await assert.rejects(studio.call('audit_support', { ...options, maxStep: 0.0001 }), /600/)
})

test('looped parent rotation and reversal count toward child sampling', async (t) => {
  const scene = rotorTrack([0, 120, 0])
  scene.animation.loop = true
  const { studio } = await load(t, {
    ...scene,
    parts: { ...scene.parts, stripe: { ...scene.parts.stripe, parent: 'base' } },
  })
  const options = {
    ...spinningAudit,
    times: [0, 1, 2],
    loads: [{ object: 'stripe', kg: 1, inertiaKgMm2: [1, 0, 0, 0, 1, 0, 0, 0, 1] }],
  }
  await assert.rejects(studio.call('audit_support', options), /half-turn.*stripe/)
  assert.equal((await studio.call('audit_support', { ...options, maxStep: 0.125 })).inputSampleCount, 17)
})

test('an accelerating rotor can overturn a centered load with no shear', async (t) => {
  // theta(t) = pi*(t-0.25)^2 in radians.
  const { studio } = await load(t, rotorTrack([11.25, 0, 45]))
  const base = { object: 'base', kg: 1 }
  const loads = [{ ...base, inertiaKgMm2: [2000, 0, 0, 0, 3000, 0, 0, 0, 4000] }]
  const point = await studio.call('audit_support', { ...spinningAudit, loads: [base] })
  assert.equal(point.passed, true)
  const result = await studio.call('audit_support', { ...spinningAudit, loads })
  const row = result.timeline[0]
  assert.equal(result.passed, false)
  assert.equal(row.reaction!.shearN, 0)
  assert.ok(Math.abs(row.reaction!.spinTorqueNmm![1] - 6 * Math.PI) < 1e-10)
  assert.ok(Math.abs(row.loadXY![0] + 6 * Math.PI) < 1e-10)
  assert.ok(Math.abs(row.edgeMomentNmm! - (12 - 6 * Math.PI)) < 1e-10)
  await assert.rejects(
    studio.call('audit_support', { ...spinningAudit, loads, inertial: undefined }),
    /requires an inertial/,
  )
  for (const inertiaKgMm2 of [
    [1, 1, 0, 0, 1, 0, 0, 0, 1],
    [1, 0, 0, 0, 1, 0, 0, 0, 3],
    [0, 0, 0, 0, 1, 0, 0, 0, 1],
  ]) {
    await assert.rejects(
      studio.call('audit_support', { ...spinningAudit, loads: [{ ...base, inertiaKgMm2 }] }),
      /physically realizable/,
    )
  }
  const half = await load(t, rotorTrack([0, 180, 210]))
  await assert.rejects(half.studio.call('audit_support', { ...spinningAudit, loads }), /half-turn/)
})

for (const backend of ['native', 'rapier']) {
  test(backend + ' fitted tilted rotor supplies a gyroscopic moment at constant speed', async (t) => {
    const { studio } = await load(t, {
      ...carriage,
      animation: undefined,
      parts: {
        ...carriage.parts,
        rotor: {
          shape: 'box',
          material: 'ink',
          dimensions: [2, 4, 6],
          position: [0, 0, 8],
          rotation: [0, 45, 0],
        },
      },
      physics: {
        backend,
        dt: 1 / 120,
        gravity: [0, 0, 0],
        bodies: {
          rotor: {
            type: 'dynamic',
            shape: 'box',
            rotationAxis: 'z',
            angularVelocity: [0, 0, 2],
            mass: 3,
          },
        },
      },
    })
    const rotor = { object: 'rotor', inertiaKgMm2: 'fitted' as const }
    const result = await studio.call('audit_support', { ...spinningAudit, loads: [rotor] })
    const torque = result.timeline[0].reaction!.spinTorqueNmm!
    // Principal moments 13 and 5 tilted 45 degrees give Ixz = -4.
    // Spin about world Z rotates this product of inertia through 0.5 rad.
    assert.ok(Math.abs(torque[0] - 0.016 * Math.sin(0.5)) < 1e-5, JSON.stringify(torque))
    assert.ok(Math.abs(torque[1] + 0.016 * Math.cos(0.5)) < 1e-5, JSON.stringify(torque))
    assert.ok(Math.abs(torque[2]) < 1e-5)
    await assert.rejects(
      studio.call('audit_support', { ...spinningAudit, loads: [{ ...rotor, kg: 1 }] }),
      /without overrides/,
    )
  })
}

for (const backend of ['native', 'rapier'] as const) {
  test(backend + ' game rotation is checked even at omitted replay ticks', async (t) => {
    const { studio } = await load(t, {
      ...orchard,
      physics: {
        ...orchard.physics,
        backend,
        bodies: {
          ...orchard.physics.bodies,
          moon: { ...orchard.physics.bodies.moon, angularVelocity: [0, 0, 42] },
        },
      },
    })
    const options = {
      objects: ['deck'],
      planeZ: -2,
      loads: [{ object: 'moon', inertiaKgMm2: 'fitted' as const }],
      replay: { inputs: [{ x: 0, y: 0, ticks: 60 }], ticks: [3, 21, 39] },
      inertial: { gravityMmS2: [0, 0, -240] as [number, number, number] },
    }
    await assert.rejects(studio.call('audit_support', options), /half-turn.*moon.*3 and 21 ticks/)
    const refined = await studio.call('audit_support', { ...options, maxStep: 3 })
    assert.equal(refined.inputSampleCount, 13)
    assert.equal(refined.timeline[0].sample, 6)
  })
}

test('spin faster than a half-turn per tick requires a smaller simulation timestep', async (t) => {
  const { studio } = await load(t, {
    ...rotorBalance,
    physics: {
      ...rotorBalance.physics,
      bodies: {
        shaft: { ...rotorBalance.physics.bodies.shaft, angularVelocity: [0, 0, 240 * Math.PI] },
      },
    },
  })
  await assert.rejects(
    studio.call('audit_support', {
      ...spinningAudit,
      objects: ['base'],
      loads: [{ object: 'shaft', inertiaKgMm2: 'fitted' }],
      times: [0, 1 / 120, 2 / 120],
    }),
    /within one physics tick.*shaft/,
  )
})

test('opposed weights on different planes transfer a rotating couple to the base', async (t) => {
  const { studio, revision } = await load(t, rotorBalance)
  const shaft = { object: 'shaft', inertiaKgMm2: 'fitted' as const }
  const options = {
    objects: ['base'],
    planeZ: 0,
    loads: [{ object: 'base', kg: 1 }, shaft],
    inertial: { gravityMmS2: [0, 0, -9810] as [number, number, number] },
    times: [0, 0.025, 0.05, 0.075, 0.1, 0.125, 0.15],
  }
  const result = await studio.call('audit_support', options)
  assert.equal(result.failures, 4)
  await assert.rejects(
    studio.call('audit_support', { ...options, times: [0, 0.15, 0.3] }),
    /half-turn.*shaft/,
  )
  const formerlyAliased = await studio.call('audit_support', {
    ...options,
    times: [0, 0.15, 0.3],
    maxStep: 0.025,
  })
  assert.equal(formerlyAliased.passed, false)
  assert.equal(formerlyAliased.inputSampleCount, 13)
  const refined = await studio.call('audit_support', { ...options, times: [0, 0.15], maxStep: 0.025 })
  assert.equal(refined.inputSampleCount, 7)
  assert.deepEqual(
    refined.timeline.map((r) => r.loadXY),
    result.timeline.map((r) => r.loadXY),
  )
  await assert.rejects(studio.call('audit_support', { ...options, maxStep: 0.001 }), /one physics tick/)
  // Cylinder radius 3, two boxes and two radius-4 spheres of relative density 4.
  // Sum centripetal moments of the four eccentric masses independently.
  const arm = 20 * 4 * 4,
    weight = 4 * (4 / 3) * Math.PI * 4 ** 3
  const kgPerVolume = 2 / (360 * Math.PI + 2 * (arm + weight))
  const radius = (2 * kgPerVolume * 8 * (10 * arm + 20 * weight) * 42 ** 2) / (3 * 9810)
  for (const row of result.timeline) {
    const phase = row.sample * 42
    assert.ok(Math.abs(row.loadXY![0] - radius * Math.cos(phase)) < 1e-8)
    assert.ok(Math.abs(row.loadXY![1] - radius * Math.sin(phase)) < 1e-8)
  }
  if (process.env.TEST_LEAN) {
    const checked = await studio.call('audit_support', {
      ...options,
      summaryOnly: true,
      inertial: { ...options.inertial, staticFriction: 1, checkFriction: true },
    })
    assert.equal(checked.passed, false)
    assert.equal(checked.frictionProof?.status, 'verified')
    assert.deepEqual(checked.frictionProof?.samples, options.times.slice(1, -1))
    assert.deepEqual(checked.frictionProof?.unchecked, [])
    assert.deepEqual(checked.frictionProof?.tipping, [0.025, 0.05, 0.1, 0.125])
  }
  const balanced = await studio.call('audit_support', {
    ...options,
    changes: {
      parts: {
        east: { position: [20, 0, 0] },
        upper: { position: [10, 0, 0] },
        west: { position: [-20, 0, 0] },
        lower: { position: [-10, 0, 0] },
      },
    },
  })
  assert.equal(balanced.passed, true)
  for (const row of balanced.timeline) assert.ok(Math.abs(row.marginMm! - 9) < 1e-9)
  assert.equal((await studio.call('inspect', {})).revision, revision)
})

function twistingLoad(staticFriction?: number) {
  return {
    objects: ['left', 'right'],
    planeZ: 0,
    times: [0, 0.25, 0.5],
    loads: [{ object: 'base', kg: 1, inertiaKgMm2: [1000, 0, 0, 0, 1000, 0, 0, 0, 2000] }],
    inertial: { gravityMmS2: [0, 0, -1000] as [number, number, number], staticFriction },
    changes: {
      animation: {
        duration: 1,
        loop: false,
        tracks: [
          {
            target: 'parts.base.rotation',
            keys: [0, 0.25, 0.5].map((time) => ({
              time,
              value: [0, 0, 180 * time * time] as [number, number, number],
            })),
          },
        ],
      },
    },
  }
}

test('yaw can exhaust grip with zero shear and a centered load', async (t) => {
  const { studio, revision } = await load(t, carriage)
  const unchecked = await studio.call('audit_support', twistingLoad())
  assert.equal(unchecked.passed, true)
  assert.equal(unchecked.timeline[0].friction, undefined)
  const failed = await studio.call('audit_support', twistingLoad(0.5))
  assert.equal(failed.passed, false)
  const row = failed.timeline[0]
  assert.deepEqual(row.failures, ['twist'])
  assert.equal(row.marginMm, 9)
  assert.equal(row.reaction!.shearN, 0)
  assert.equal(row.reaction!.sliding, false)
  assert.ok(Math.abs(row.reaction!.yawMomentNmm! - 4 * Math.PI) < 1e-10)
  assert.equal(row.friction?.status, 'infeasible')
  // At radius 15 and normal load 1 the minimum coefficient is 4π/15.
  const limit = await studio.call('audit_support', twistingLoad((4 * Math.PI) / 15))
  assert.equal(limit.passed, true)
  assert.equal(limit.timeline[0].friction?.status, 'feasible')
  assert.equal((await studio.call('inspect', {})).revision, revision)
})

for (const backend of ['native', 'rapier'] as const)
  test(
    backend + ' separates unloaded, tensile and supported demands on one falling trajectory',
    async (t) => {
      // Binary fractions isolate the zero-force boundary from timestep rounding.
      const { studio, revision } = await load(t, {
        ...carriage,
        animation: undefined,
        parts: { ...carriage.parts, base: { ...carriage.parts.base, position: [0, 0, 16] } },
        physics: {
          backend,
          dt: 1 / 128,
          gravity: [0, 0, -64],
          bodies: { base: { type: 'dynamic', shape: 'box', mass: 2 } },
        },
      })
      const checkFriction = Boolean(process.env.TEST_LEAN)
      for (const [g, normal] of [
        [-64, 0],
        [-32, -0.064],
        [-96, 0.064],
      ]) {
        const result = await studio.call('audit_support', {
          revision,
          objects: ['left', 'right'],
          planeZ: 0,
          loads: [{ object: 'base', inertiaKgMm2: 'fitted' }],
          times: [0, 0.5],
          maxStep: 0.125,
          inertial: { gravityMmS2: [0, 0, g], staticFriction: 1, checkFriction },
        })
        assert.equal(result.passed, normal > 0)
        assert.deepEqual(
          result.timeline.map((r) => r.reaction!.normalN),
          [normal, normal, normal],
        )
        if (checkFriction) {
          assert.equal(result.frictionProof?.status, 'verified')
          assert.deepEqual(result.frictionProof?.unchecked, [])
          assert.deepEqual(result.frictionProof?.noCompression, normal > 0 ? [] : [0.125, 0.25, 0.375])
        }
      }
    },
  )

test('normal load intervals cover the same example split in source, native GLB and WebAssembly', async (t) => {
  const { studio, revision } = await load(t, carriage)
  const options = {
    revision,
    objects: ['left', 'right'],
    loads: [{ object: 'base', kg: 1 }],
    planeZ: 0,
    loadSharing: true,
  }
  await assert.rejects(studio.call('audit_support', options), /requires inertial or equilibrium/)
  const source = await studio.call('audit_support', {
    ...options,
    equilibrium: { effectiveGravityMmS2: [0, 0, -10000] },
  })
  const check = (row: (typeof source.timeline)[number]) => {
    assert.equal(row.normalLoadStatus, 'feasible')
    const loads = row.normalLoads!
    assert.equal(loads.length, 2)
    for (const f of loads) {
      assert.ok(Math.abs(f.minN - 4) < 1e-6)
      assert.ok(Math.abs(f.maxN - 6) < 1e-6)
      assert.ok(Math.abs(f.exampleN - 5) < 1e-6)
    }
  }
  check(source.timeline[0])
  const inertial = { gravityMmS2: [0, 0, -10000] as [number, number, number] }
  const exported = await studio.call('audit_glb_support', {
    ...options,
    hz: 2,
    motion: { fps: 4 },
    shot: false,
    inertial,
    review: true,
  })
  const html = readFileSync(exported.review!, 'utf8')
  assert.match(html, /Normal force by support/)
  const bytes = await glb(evaluate(carriage), { motion: { fps: 4 }, shot: false })
  const { revision: _, ...input } = options
  const web = await auditGlbSupport(
    bytes,
    { ...input, hz: 2, inertial },
    new WebAssembly.Module(readFileSync(rigidWasmFile)),
  )
  assert.deepEqual(web.timeline, exported.timeline)
  web.timeline.forEach(check)
  const tipped = await studio.call('audit_support', {
    ...options,
    loads: [{ object: 'payload', kg: 1 }],
    times: [2],
    equilibrium: { effectiveGravityMmS2: [0, 0, -10000] },
  })
  assert.equal(tipped.timeline[0].normalLoads, null)
  assert.equal(tipped.timeline[0].normalLoadStatus, 'unsupported')
})

test('normal limits gate the simultaneous split and keep the original reaction ranges', async (t) => {
  const { studio, revision } = await load(t, carriage)
  const common = { objects: ['left', 'right'], loads: [{ object: 'base', kg: 1 }], planeZ: 0 }
  const audit = (normalLimitsN: Record<string, number>) =>
    studio.call('audit_support', {
      ...common,
      revision,
      normalLimitsN,
      equilibrium: { effectiveGravityMmS2: [0, 0, -10000] },
    })
  const conditional = await audit({ left: 4.5 })
  assert.equal(conditional.passed, true)
  const sample = conditional.timeline[0]
  assert.equal(sample.capacityStatus, 'conditional')
  const [a, b] = sample.normalLoads!
  assert.equal(a.overload, 'possible')
  assert.equal(a.maxN, 6)
  assert.ok(a.exampleN <= 4.5 + 1e-9)
  assert.ok(Math.abs(a.exampleN + b.exampleN - 10) < 1e-9)
  for (const axis of [0, 1])
    assert.ok(Math.abs(a.centerXY![axis] * a.exampleN + b.centerXY![axis] * b.exampleN) < 1e-8)
  assert.equal((await audit({ left: 6, right: 6 })).timeline[0].capacityStatus, 'within')
  const joint = await audit({ left: 4.5, right: 4.5 })
  assert.equal(joint.passed, false)
  assert.equal(joint.timeline[0].capacityStatus, 'overload')
  assert.ok(joint.timeline[0].normalLoads!.every((r) => r.overload === 'possible'))
  assert.deepEqual(joint.timeline[0].failures, ['overload'])
  const tipped = await audit({ left: 3.9 })
  assert.equal(tipped.timeline[0].normalLoads![0].overload, 'unavoidable')
  assert.equal(tipped.passed, false)
  await assert.rejects(audit({ missing: 1 }), /Unknown limited support/)
  await assert.rejects(audit({ left: -1 }))
  const bytes = await glb(evaluate(carriage), { motion: { fps: 4 }, shot: false })
  const options = {
    ...common,
    normalLimitsN: { left: 4.5 },
    hz: 4,
    inertial: { gravityMmS2: [0, 0, -10000] as [number, number, number] },
  }
  const native = await auditGlbSupport(bytes, options)
  const web = await auditGlbSupport(bytes, options, new WebAssembly.Module(readFileSync(rigidWasmFile)))
  assert.deepEqual(native.timeline, web.timeline)
  assert.ok(
    native.passed &&
      native.timeline.every(
        (r) => r.capacityStatus === 'conditional' && r.normalLoads![0].exampleN <= 4.5 + 1e-8,
      ),
  )
  const blocked = await studio.call('optimize_motion', {
    revision,
    candidates: [4, 8],
    support: { ...common, inertial: options.inertial, rates: [4], normalLimitsN: { left: 3 } },
  })
  assert.equal(blocked.selected, null)
})

test('a pressure cap and a yaw demand can pass separately and fail together', async (t) => {
  const { studio, revision } = await load(t, carriage)
  const normalLimitsN = { left: 0.41 }
  const twist = twistingLoad(0.86)
  const pressureOnly = await studio.call('audit_support', { revision, ...twistingLoad(), normalLimitsN })
  assert.equal(pressureOnly.passed, true)
  assert.equal((await studio.call('audit_support', { revision, ...twist })).passed, true)
  const combined = await studio.call('audit_support', { revision, ...twist, normalLimitsN })
  const row = combined.timeline[0]
  assert.equal(row.capacityStatus, 'conditional')
  assert.equal(row.jointFriction, 'infeasible')
  assert.deepEqual(row.failures, ['limitedFriction'])
  assert.equal(combined.passed, false)
  const feasible = await studio.call('audit_support', { revision, ...twistingLoad(1.2), normalLimitsN })
  const sample = feasible.timeline[0]
  assert.ok(feasible.passed)
  const friction = sample.friction
  if (friction?.status !== 'feasible') assert.fail('Expected a shared traction witness')
  let yaw = 0
  for (const load of sample.normalLoads!) {
    const forces: typeof friction.contacts = friction.contacts.filter((c) => c.object === load.object)
    assert.ok(Math.abs(forces.reduce((n, c) => n + c.forceN[2], 0) - load.exampleN) < 1e-10)
    assert.ok(load.exampleN <= (load.limitN ?? 1) + 1e-9)
    for (const {
      pointXY: [x, y],
      forceN: [u, v, f],
    } of forces) {
      assert.ok(Math.hypot(u, v) <= 1.2 * f + 1e-12)
      yaw += x * v - y * u
    }
  }
  assert.ok(Math.abs(yaw - 4 * Math.PI) < 1e-7)
})

test(
  'Lean checks per-support traction, caps and separation',
  { skip: !process.env.TEST_LEAN },
  async (t) => {
    const { studio, revision } = await load(t, carriage)
    for (const mu of [1.2, 0.86]) {
      const twist = twistingLoad(mu)
      const result = await studio.call('audit_support', {
        revision,
        ...twist,
        normalLimitsN: { left: 0.41 },
        inertial: { ...twist.inertial, checkFriction: true },
      })
      const proof = result.frictionProof
      if (proof?.status !== 'verified' || !('observations' in proof)) assert.fail(JSON.stringify(proof))
      assert.deepEqual(proof.jointSamples, [0.25])
      const packet = JSON.parse(readFileSync(proof.observations, 'utf8'))
      const f = packet.samples[0].evidence
      assert.equal(f.status, mu > 1 ? 'feasible' : 'infeasible')
      const left = f.patches.find((p: { object: string }) => p.object === 'left')
      if (mu > 1) {
        const swapped = structuredClone(packet)
        const [a, b] = swapped.samples[0].evidence.patches
        const points = a.points
        a.points = b.points
        b.points = points
        assert.equal((await verifySupportFriction(swapped)).status, 'rejected')
      }
      left.limitN = mu > 1 ? 0 : 1
      assert.equal((await verifySupportFriction(packet)).status, 'rejected')
    }
  },
)

test(
  'zero twist certifies capped pressure and avoids uncapped fallback on overload',
  { skip: !process.env.TEST_LEAN },
  async (t) => {
    const { studio, revision } = await load(t, carriage)
    const request = twistingLoad(0.6)
    for (const key of request.changes.animation.tracks[0].keys) key.value[2] = 0
    const audit = (left: number) =>
      studio.call('audit_support', {
        revision,
        ...request,
        normalLimitsN: { left },
        inertial: { ...request.inertial, checkFriction: true },
      })
    const proof = (await audit(0.41)).frictionProof
    assert.equal(proof?.status, 'verified')
    assert.deepEqual(proof && 'jointSamples' in proof && proof.jointSamples, [0.25])
    const overloaded = await audit(0.3)
    assert.equal(overloaded.passed, false)
    assert.equal(overloaded.frictionProof?.status, 'noEvidence')
    assert.deepEqual(overloaded.frictionProof?.unchecked, [0.25])
  },
)
