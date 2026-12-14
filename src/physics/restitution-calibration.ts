import { z } from 'zod'
import { sha256 } from '../digest.js'
import { predictImpact } from './impact-calibration.js'
import { restitutionPoint, type Material } from './restitution.js'

const trial = restitutionPoint.extend({
  id: z.string().trim().min(1).max(96),
  speedMmS: restitutionPoint.shape.speedMmS
    .min(1e-9)
    .describe('Positive incoming normal speed in mm/s.'),
})
export const reboundShape = {
  fit: z
    .array(trial)
    .min(2)
    .max(512)
    .describe('Measured coefficient at two or more distinct speeds. Each record has equal weight.'),
  holdout: z
    .array(trial)
    .min(1)
    .max(512)
    .describe('Independent rebound measurements excluded from both fits.'),
}
type Trial = z.output<typeof trial>

// Solve for the coefficients at the ends of the observed speed interval.
// The constrained minimizer is either interior or on one of four edges.
function fitLine(rows: Trial[]) {
  const speeds = rows.map((row) => row.speedMmS)
  const low = Math.min(...speeds),
    high = Math.max(...speeds)
  if (low === high) throw Error('Fit requires at least two distinct incoming speeds')
  let aa = 0,
    ab = 0,
    bb = 0,
    ay = 0,
    by = 0
  for (const { speedMmS, restitution: y } of rows) {
    const b = (speedMmS - low) / (high - low),
      a = 1 - b
    aa += a * a
    ab += a * b
    bb += b * b
    ay += a * y
    by += b * y
  }
  const det = aa * bb - ab * ab
  const clamp = (x: number) => Math.max(0, Math.min(1, x))
  const candidates = [
    [clamp((ay * bb - by * ab) / det), clamp((by * aa - ay * ab) / det)],
    [0, clamp(by / bb)],
    [1, clamp((by - ab) / bb)],
    [clamp(ay / aa), 0],
    [clamp((ay - ab) / aa), 1],
  ]
  function loss([x, y]: number[]) {
    return rows.reduce((sum, row) => {
      const prediction = x + (y - x) * ((row.speedMmS - low) / (high - low))
      return sum + (prediction - row.restitution) ** 2
    }, 0)
  }
  const [x, y] = candidates.sort((a, b) => loss(a) - loss(b))[0]
  return [
    { speedMmS: low, restitution: x },
    { speedMmS: high, restitution: y },
  ]
}

function score(rows: Trial[], material: Material) {
  let squared = 0,
    speedSquared = 0,
    worst = 0
  const observations = rows.map(({ id, speedMmS, restitution }) => {
    // Radius and mass cancel for a central, frictionless impact.
    const rebound = predictImpact([0, -speedMmS, 0], 1, { ...material, friction: 0 })[1]
    const predicted = rebound / speedMmS
    const error = predicted - restitution
    squared += error ** 2
    speedSquared += (speedMmS * error) ** 2
    worst = Math.max(worst, Math.abs(error))
    return { id, predicted, error }
  })
  return {
    rmsCoefficientError: Math.sqrt(squared / rows.length),
    rmsReboundErrorMmS: Math.sqrt(speedSquared / rows.length),
    maxCoefficientError: worst,
    observations,
  }
}

export function calibrateRestitution(input: z.output<z.ZodObject<typeof reboundShape>>) {
  const { fit, holdout } = input
  if (new Set([...fit, ...holdout].map((row) => row.id)).size !== fit.length + holdout.length)
    throw Error('Impact ids must be distinct across both sets')
  const baseline = fit.reduce((sum, row) => sum + row.restitution, 0) / fit.length
  const curve = fitLine(fit)
  function evaluate(material: Material) {
    return { fit: score(fit, material), holdout: score(holdout, material) }
  }
  const constant = evaluate({ restitution: baseline })
  const linear = evaluate({ restitution: baseline, restitutionCurve: curve })
  return {
    model: 'normal-rebound-v1',
    inputSha256: sha256(JSON.stringify(input)),
    restitution: baseline,
    restitutionCurve: curve,
    outsideFitSpeeds: holdout
      .filter((row) => row.speedMmS < curve[0].speedMmS || row.speedMmS > curve[1].speedMmS)
      .map((row) => row.id),
    constant,
    linear,
  }
}
