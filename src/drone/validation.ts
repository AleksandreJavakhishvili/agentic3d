import { Quaternion } from 'three'
import { z } from 'zod'
import { fly, runShape } from './run.js'
import { totalTicks } from './scenario.js'

const xyz = z.tuple([z.number(), z.number(), z.number()])
const sample = z.strictObject({
  time: z.number().nonnegative().describe('Seconds from simulation start, strictly increasing'),
  position: xyz.describe('Local XYZ metres, Z up'),
  velocity: xyz.optional().describe('Local XYZ metres per second'),
  attitude: z
    .tuple([z.number(), z.number(), z.number(), z.number()])
    .refine((q) => Math.abs(Math.hypot(...q) - 1) <= 1e-3, 'Expected a unit quaternion')
    .optional()
    .describe('Body to local unit quaternion [x,y,z,w]'),
  remainingWh: z.number().nonnegative().optional().describe('Remaining battery energy in Wh'),
})
const reference = z
  .array(sample)
  .min(2)
  .max(72001)
  .superRefine((rows, ctx) => {
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].time <= rows[i - 1].time)
        return ctx.addIssue({
          code: 'custom',
          path: [i, 'time'],
          message: 'Times must strictly increase',
        })
      for (const key of ['velocity', 'attitude', 'remainingWh'] as const)
        if ((rows[i][key] === undefined) !== (rows[0][key] === undefined))
          return ctx.addIssue({
            code: 'custom',
            path: [i, key],
            message: 'Supply this channel for every sample or none',
          })
    }
  })
const limit = z.number().nonnegative().optional()
const limits = z
  .strictObject({ rmse: limit, peak: limit })
  .refine((v) => v.rmse !== undefined || v.peak !== undefined, 'Specify rmse or peak')
  .optional()
const thresholds = z
  .strictObject({
    positionM: limits,
    velocityMps: limits,
    attitudeDeg: limits,
    remainingWh: limits,
  })
  .refine((v) => Object.values(v).some(Boolean), 'Specify at least one threshold')

export const validationShape = {
  config: runShape.config,
  inputs: runShape.inputs,
  engine: runShape.engine,
  provenance: z.enum(['measured', 'synthetic']).describe('Caller-declared reference origin, unverified'),
  source: z.string().trim().min(1).max(256).optional().describe('Recording or fixture identifier'),
  reference: reference.describe(
    'Time-aligned local trace. Include each optional channel throughout or omit it.',
  ),
  thresholds: thresholds
    .optional()
    .describe('Inclusive upper limits on sample RMSE and peak absolute error'),
}

function interpolate(a: number, b: number, t: number) {
  return t === 1 ? b : a + t * (b - a)
}

function vectorError(a: number[], b: number[], t: number, observed: number[]) {
  return Math.hypot(...observed.map((x, i) => interpolate(a[i], b[i], t) - x))
}

function angleError(a: number[], b: number[], t: number, observed: number[]) {
  const q = new Quaternion().fromArray(a).normalize().slerp(new Quaternion().fromArray(b).normalize(), t)
  const r = new Quaternion().fromArray(observed).normalize()
  // Shorter chord handles antipodal representations and retains precision near zero.
  const sign = q.dot(r) < 0 ? -1 : 1
  const chord = Math.hypot(q.x - sign * r.x, q.y - sign * r.y, q.z - sign * r.z, q.w - sign * r.w)
  return (4 * Math.asin(chord / 2) * 180) / Math.PI
}

export function validateFlight(
  entry: Parameters<typeof fly>[0],
  options: z.output<z.ZodObject<typeof validationShape>>,
) {
  const { reference, thresholds, provenance, source } = options
  // fly defaults an empty recording to 1200 ticks and includes both endpoints in its 1024 rows.
  const ticks = totalTicks(options.inputs ?? entry.scene.drone?.inputs ?? []) || 1200
  const stride = Math.ceil(ticks / 1023)
  const { revision, engine, hz, samples, summary } = fly(entry, { ...options, stride })
  const endTime = reference.at(-1)!.time
  if (endTime > summary.seconds) throw Error('Reference extends beyond the simulated flight')

  let right = 1
  const errors = reference.map((row) => {
    while (samples[right].time < row.time) right++
    const a = samples[right - 1],
      b = samples[right]
    // Use actual timestamps because the final stride may be shorter.
    const t = (row.time - a.time) / (b.time - a.time)
    return {
      positionM: vectorError(a.position, b.position, t, row.position),
      velocityMps: row.velocity && vectorError(a.velocity, b.velocity, t, row.velocity),
      attitudeDeg: row.attitude && angleError(a.orientation, b.orientation, t, row.attitude),
      remainingWh:
        row.remainingWh === undefined
          ? undefined
          : Math.abs(interpolate(a.remainingWh, b.remainingWh, t) - row.remainingWh),
    }
  })

  function metric(key: keyof (typeof errors)[number]) {
    const bounds = thresholds?.[key]
    if (errors[0][key] === undefined) {
      if (bounds) throw Error('Threshold requires reference data for ' + key)
      return
    }
    let sum = 0,
      peak = 0,
      peakTime = reference[0].time
    for (const [i, row] of errors.entries()) {
      const error = row[key]!
      sum += error * error
      if (error > peak) {
        peak = error
        peakTime = reference[i].time
      }
    }
    if (!Number.isFinite(sum)) throw Error('Non-finite error for ' + key)
    const rmse = Math.sqrt(sum / errors.length)
    const passed = bounds
      ? (bounds.rmse === undefined || rmse <= bounds.rmse) &&
        (bounds.peak === undefined || peak <= bounds.peak)
      : null
    return { rmse, peak, peakTime, bounds, passed }
  }
  const metrics = {
    positionM: metric('positionM')!,
    velocityMps: metric('velocityMps'),
    attitudeDeg: metric('attitudeDeg'),
    remainingWh: metric('remainingWh'),
  }
  return {
    revision,
    engine,
    hz,
    stride,
    simulationSeconds: summary.seconds,
    provenance,
    source,
    scope:
      provenance === 'synthetic'
        ? 'Synthetic fixture comparison only'
        : 'Caller-reported measurements, unverified',
    sampleCount: reference.length,
    startTime: reference[0].time,
    endTime,
    metrics,
    passed: thresholds ? Object.values(metrics).every((m) => m?.passed !== false) : null,
  }
}
