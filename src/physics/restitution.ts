import { z } from 'zod'

export const restitutionValue = z.number().min(0).max(1)
export const restitutionPoint = z.strictObject({
  speedMmS: z.number().min(0).max(1e9),
  restitution: restitutionValue,
})
export const restitutionCurve = z
  .array(restitutionPoint)
  .min(2)
  .max(32)
  .refine(
    (points) => points.every((p, i) => !i || p.speedMmS > points[i - 1].speedMmS),
    'Restitution speeds must increase strictly',
  )
  .describe(
    'Native only. Overrides scalar restitution. Linear in closing normal speed (mm/s), constant outside the sampled speeds.',
  )

export type Material = { restitution: number; restitutionCurve?: z.output<typeof restitutionCurve> }
export type Restitution = number | ((speedMmS: number) => number)

function coefficient(material: Material, speedMmS: number) {
  const points = material.restitutionCurve
  if (!points) return material.restitution
  if (speedMmS <= points[0].speedMmS) return points[0].restitution
  for (let i = 1; i < points.length; i++) {
    const upper = points[i],
      lower = points[i - 1]
    if (speedMmS === upper.speedMmS) return upper.restitution
    if (speedMmS < upper.speedMmS) {
      const t = (speedMmS - lower.speedMmS) / (upper.speedMmS - lower.speedMmS)
      return lower.restitution + (upper.restitution - lower.restitution) * t
    }
  }
  return points[points.length - 1].restitution
}

// Retain the scalar path for ordinary materials and inelastic support groups.
export function pairRestitution(a: Material, b: Material): Restitution {
  if (!a.restitutionCurve && !b.restitutionCurve) return (a.restitution + b.restitution) / 2
  const at = (speed: number) => (coefficient(a, speed) + coefficient(b, speed)) / 2
  if (!at(0) && ![a, b].some((m) => m.restitutionCurve?.some((p) => p.restitution > 0))) return 0
  return at
}
export function atSpeed(law: Restitution, speedMmS: number) {
  return typeof law === 'number' ? law : law(Math.max(0, speedMmS))
}
