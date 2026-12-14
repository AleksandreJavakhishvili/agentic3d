import './isolated.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { openStudio } from '../src/sdk.js'
import { fly, runShape } from '../src/drone/run.js'
import { validateFlight, validationShape } from '../src/drone/validation.js'

const schema = z.strictObject(validationShape)
const skip = !process.env.TEST_CORE
const first = { time: 0, position: [0, 0, 2] }
const last = { ...first, time: 1 }
const fixture = { provenance: 'synthetic', reference: [first, last] }

test('reference requires provenance, ordered finite samples and complete channels', () => {
  assert.doesNotThrow(() => z.toJSONSchema(schema))
  for (const reference of [
    [first],
    [first, first],
    [last, first],
    [{ ...first, time: -1 }, last],
    [first, { ...last, time: Infinity }],
    [first, { ...last, position: [0, NaN, 2] }],
    [first, { ...last, velocity: [0, 0, 0] }],
    [{ ...first, attitude: [0, 0, 0, 1] }, last],
    [{ ...first, remainingWh: 0 }, last],
    [first, last].map((r) => ({ ...r, remainingWh: -1 })),
    [first, last].map((r) => ({ ...r, attitude: [0, 0, 0, 0] })),
    [first, last].map((r) => ({ ...r, attitude: [0, 0, 0, 2] })),
    [first, last].map((r) => ({ ...r, velocty: [0, 0, 0] })),
  ])
    assert.throws(() => schema.parse({ ...fixture, reference }))
  assert.throws(() => schema.parse({ reference: fixture.reference }))
  for (const thresholds of [
    {},
    { positionM: {} },
    { positionM: { peak: -1 } },
    { attitudeDeg: { rmse: Infinity } },
  ])
    assert.throws(() => schema.parse({ ...fixture, thresholds }))
})

function near(value: number, expected: number) {
  assert.ok(Math.abs(value - expected) < 1e-9, `${value} != ${expected}`)
}

test('synthetic hover yields sample RMSE, peak times and inclusive limits', { skip }, async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const entry = await studio.call('inspect', {})
  const options = schema.parse({
    provenance: 'synthetic',
    source: 'hover offsets',
    inputs: [{ ticks: 120 }],
    reference: [
      { ...first, velocity: [0, 0, 0], attitude: [0, 0, 0, -1], remainingWh: 29 },
      {
        time: 0.17,
        position: [3, 4, 2],
        velocity: [0, 0, 2],
        attitude: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
        remainingWh: 29,
      },
      { ...last, velocity: [0, 0, 0], attitude: [0, 0, 0, 1], remainingWh: 29 },
    ],
    thresholds: { positionM: { peak: 5 }, velocityMps: { rmse: 1 }, attitudeDeg: { peak: 91 } },
  })
  const result = await studio.call('drone_validate', { revision: entry.revision, ...options })
  assert.equal(result.provenance, 'synthetic')
  assert.match(result.scope, /Synthetic/)
  assert.equal(result.source, 'hover offsets')
  assert.equal(result.revision, entry.revision)
  assert.equal(result.passed, false)
  const { positionM, velocityMps, attitudeDeg, remainingWh } = result.metrics
  near(positionM.rmse, Math.sqrt(25 / 3))
  assert.equal(positionM.peakTime, 0.17)
  assert.equal(positionM.passed, true)
  near(velocityMps!.rmse, Math.sqrt(4 / 3))
  assert.equal(velocityMps!.passed, false)
  near(attitudeDeg!.rmse, 90 / Math.sqrt(3))
  near(attitudeDeg!.peak, 90)
  assert.equal(remainingWh!.peak, 1)
  assert.equal(remainingWh!.passed, null)
  const baseline = validateFlight(entry, schema.parse(fixture))
  assert.equal(baseline.passed, null)
  assert.equal(baseline.metrics.velocityMps, undefined)
  assert.throws(
    () => validateFlight(entry, schema.parse({ ...fixture, thresholds: { velocityMps: { peak: 1 } } })),
    /velocityMps/,
  )
  assert.throws(
    () => validateFlight(entry, schema.parse({ ...fixture, inputs: [{ ticks: 119 }] })),
    /beyond/,
  )
})

test('WASM interpolates irregular times including a shortened last stride', { skip }, async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const entry = await studio.call('inspect', {})
  const plan = { engine: 'wasm', inputs: [{ ticks: 1025, yaw: 0.5, climb: 0.3 }] }
  const { samples } = fly(entry, z.strictObject(runShape).parse({ ...plan, stride: 2 }))
  // Synthetic midpoints. Normalized quaternion sums equal SLERP at half time.
  const reference = [3, 81, 512].map((i) => {
    const a = samples[i],
      b = samples[i + 1]
    const mean = (x: number[], y: number[]) => x.map((v, j) => (v + y[j]) / 2)
    const q = mean(a.orientation, b.orientation)
    return {
      time: (a.time + b.time) / 2,
      position: mean(a.position, b.position),
      velocity: mean(a.velocity, b.velocity),
      attitude: q.map((v) => -v / Math.hypot(...q)),
      remainingWh: (a.remainingWh + b.remainingWh) / 2,
    }
  })
  const limit = { peak: 1e-9 }
  const result = validateFlight(
    entry,
    schema.parse({
      ...fixture,
      ...plan,
      reference,
      thresholds: { positionM: limit, velocityMps: limit, attitudeDeg: limit, remainingWh: limit },
    }),
  )
  assert.equal(result.stride, 2)
  assert.equal(result.sampleCount, 3)
  assert.equal(result.engine, 'wasm')
  assert.equal(result.passed, true, JSON.stringify(result.metrics))
})
