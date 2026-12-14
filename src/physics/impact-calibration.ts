import { pairRestitution, type Material } from './restitution.js'
import { Quaternion, Vector3 } from 'three'
import { z } from 'zod'
import type { Scene } from '../types.js'
import { sha256 } from '../digest.js'
import { constraint, massProperties } from './impulse.js'

const component = z.number().min(-1e9).max(1e9)
const motion = z
  .tuple([component, component, component])
  .describe('Center velocity X and Z in mm/s, then spin about +Y in rad/s. Floor normal is +Z.')
const observation = z.strictObject({
  id: z.string().trim().min(1).max(96),
  before: motion,
  after: motion,
})
export const calibrationShape = {
  radiusMm: z.number().min(1e-6).max(1e6),
  fit: z
    .array(observation)
    .min(1)
    .max(256)
    .describe('Independent impacts used to estimate restitution and friction.'),
  holdout: z
    .array(observation)
    .min(1)
    .max(256)
    .describe('Separate impacts scored by the native contact solver after fitting.'),
  toleranceMmS: z
    .number()
    .min(0)
    .max(1e9)
    .describe('Maximum allowed absolute error in vx, vz and radius times spin.'),
}
type Observation = z.output<typeof observation>
type Input = z.output<z.ZodObject<typeof calibrationShape>>

// For a uniform solid sphere, mR² / I = 5/2. With tangential impulse
// per mass j, vx changes by j and R*wy by -5j/2.
const spinResponse = 2.5
function tangentialData({ before: [x, z, w], after: [u, , v] }: Observation, radius: number, e: number) {
  const slip = x - radius * w
  const load = -(1 + e) * z
  const limit = Math.abs(slip) / (1 + spinResponse)
  const linear = x - u,
    spin = radius * (v - w)
  return { load, limit, linear, spin, sign: Math.sign(slip) }
}

// At the fitted restitution, each measurement admits an interval of
// nonnegative tangential impulse magnitudes. Once the sticking limit is
// inside that interval there is no finite upper bound on friction.
function frictionRange(rows: Observation[], radius: number, e: number, tolerance: number) {
  let min = 0,
    max = Infinity
  for (const row of rows) {
    const { sign, load, limit, linear, spin } = tangentialData(row, radius, e)
    if (!sign) {
      if (Math.abs(linear) > tolerance || Math.abs(spin) > tolerance) return null
      continue
    }
    const lo = Math.max(0, sign * linear - tolerance, (sign * spin - tolerance) / spinResponse)
    const hi = Math.min(sign * linear + tolerance, (sign * spin + tolerance) / spinResponse)
    if (lo > hi || lo > limit) return null
    min = Math.max(min, lo / load)
    if (hi < limit) max = Math.min(max, hi / load)
  }
  return min > max ? null : { min, max: Number.isFinite(max) ? max : null }
}

// Project both noisy measurements onto the one-dimensional response.
function fitFriction(rows: Observation[], radius: number, e: number) {
  const segments = rows
    .map((row) => {
      const { load, limit, linear, spin, sign } = tangentialData(row, radius, e)
      const observed = (sign * (linear + spinResponse * spin)) / (1 + spinResponse ** 2)
      return { load, limit, observed, knee: limit / load }
    })
    .filter((row) => row.limit > 0)
    .sort((a, b) => a.knee - b.knee)
  if (!segments.length) return { friction: null, frictionLowerBound: null }
  // The least-squares loss for min(mu * load, limit) is quadratic
  // between consecutive sticking thresholds. Search each interval,
  // including the flat tail where no unique coefficient is identifiable.
  let best = 0,
    loss = Infinity
  for (let i = 0; i < segments.length; i++) {
    let numerator = 0,
      denominator = 0
    for (let k = i; k < segments.length; k++) {
      const { load, observed } = segments[k]
      numerator += load * observed
      denominator += load * load
    }
    const candidate = Math.max(
      i ? segments[i - 1].knee : 0,
      Math.min(segments[i].knee, numerator / denominator),
    )
    let error = 0
    for (const { observed, load, limit } of segments)
      error += (Math.min(limit, candidate * load) - observed) ** 2
    if (error <= loss) {
      best = candidate
      loss = error
    }
  }
  const bound = segments.at(-1)!.knee
  return best >= bound * (1 - 32 * Number.EPSILON)
    ? { friction: null, frictionLowerBound: bound }
    : { friction: best, frictionLowerBound: null }
}

// Score through the production impulse kernel at first touch. This
// bypasses time integration and collision detection intentionally.
export function predictImpact(
  [x, z, w]: Observation['before'],
  radius: number,
  material: Material & { friction: number },
) {
  const half = new Vector3().setScalar(radius)
  const sphere = {
    ...massProperties(
      {
        type: 'dynamic',
        shape: 'sphere',
        mass: 1,
        velocity: [x, 0, z],
        angularVelocity: [0, w, 0],
        ccd: false,
        ...material,
      },
      half,
    ),
    velocity: new Vector3(x, 0, z),
    spin: new Vector3(0, w, 0),
    position: new Vector3(0, 0, radius),
    orientation: new Quaternion(),
    inverse: new Quaternion(),
  }
  const floor = {
    ...massProperties({ type: 'fixed', shape: 'box', ...material }, half),
    velocity: new Vector3(),
    spin: new Vector3(),
    position: new Vector3(0, 0, -radius),
    orientation: new Quaternion(),
    inverse: new Quaternion(),
  }
  const solve = constraint(
    sphere,
    floor,
    new Vector3(),
    new Vector3(0, 0, 1),
    material.friction,
    pairRestitution(material, material),
    0,
  )
  solve()
  return [sphere.velocity.x, sphere.velocity.z, sphere.spin.y] as const
}

export function calibrateImpact(input: Input) {
  const { radiusMm, fit, holdout, toleranceMmS } = input
  const ids = new Set<string>()
  const training = new Set(fit.map(({ before, after }) => JSON.stringify([before, after])))
  for (const { id, before, after } of [...fit, ...holdout]) {
    if (ids.has(id)) throw Error('Duplicate impact id ' + id)
    ids.add(id)
    if (before[1] > -1e-9 || after[1] < 0)
      throw Error('Expected incoming vz <= -1e-9 and outgoing vz >= 0 for ' + id)
  }
  if (holdout.some(({ before, after }) => training.has(JSON.stringify([before, after]))))
    throw Error('Holdout repeats a fit observation')
  let cross = 0,
    square = 0
  for (const { before, after } of fit) {
    cross -= before[1] * after[1]
    square += before[1] ** 2
  }
  const restitution = Math.min(1, cross / square)
  const estimate = fitFriction(fit, radiusMm, restitution)
  const range = frictionRange(fit, radiusMm, restitution, toleranceMmS)
  const ambiguous = range?.max === null
  const friction = ambiguous ? null : estimate.friction
  const frictionLowerBound =
    estimate.frictionLowerBound ?? (ambiguous && range.min > 0 ? range.min : null)
  const evaluatedFriction = friction ?? frictionLowerBound ?? 0
  function score(rows: Observation[]) {
    let maxErrorMmS = 0,
      squared = 0
    const observations = rows.map(({ id, before, after }) => {
      const predicted = predictImpact(before, radiusMm, { restitution, friction: evaluatedFriction })
      const residualMmS = predicted.map((v, i) => (v - after[i]) * (i === 2 ? radiusMm : 1))
      for (const d of residualMmS) {
        maxErrorMmS = Math.max(maxErrorMmS, Math.abs(d))
        squared += d * d
      }
      return { id, predicted, residualMmS }
    })
    return {
      passed: friction !== null && maxErrorMmS <= toleranceMmS,
      maxErrorMmS,
      rmsErrorMmS: Math.sqrt(squared / (3 * rows.length)),
      observations,
    }
  }
  const holdoutFrictionRange = frictionRange(holdout, radiusMm, restitution, toleranceMmS)
  const trainingReport = score(fit),
    validation = score(holdout)
  return {
    model: 'solid-sphere-plane-v1',
    inputSha256: sha256(JSON.stringify(input)),
    radiusMm,
    toleranceMmS,
    restitution,
    friction,
    frictionLowerBound,
    evaluatedFriction,
    fitFrictionRange: range,
    holdoutFrictionRange,
    status:
      friction === null
        ? 'underdetermined'
        : !trainingReport.passed || !validation.passed
          ? 'outsideTolerance'
          : holdoutFrictionRange?.max == null
            ? 'unconfirmedFriction'
            : 'validated',
    fit: trainingReport,
    holdout: validation,
  }
}

// Native contacts use the arithmetic mean of both bodies' properties.
// The fit identifies the pair, so assign the same values to both bodies.
export function calibrationEdit(
  scene: Scene,
  base: number,
  sphere: string,
  support: string,
  report: ReturnType<typeof calibrateImpact>,
) {
  const physics = structuredClone(scene.physics)
  if (!physics || physics.backend !== 'native')
    throw Error('Calibration preview requires native physics')
  const ball = physics.bodies[sphere],
    plane = physics.bodies[support]
  if (
    ball?.type !== 'dynamic' ||
    ball.shape !== 'sphere' ||
    plane?.type !== 'fixed' ||
    plane.shape !== 'box'
  )
    throw Error('Select a dynamic sphere and fixed box support')
  if (report.status !== 'validated' || report.friction === null) return null
  for (const body of [ball, plane]) {
    body.friction = report.friction
    delete body.restitutionCurve
    body.restitution = report.restitution
  }
  return { base, label: 'Impact calibration ' + report.inputSha256.slice(0, 12), changes: { physics } }
}
