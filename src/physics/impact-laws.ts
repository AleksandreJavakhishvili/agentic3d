import { z } from 'zod'
import { vectorSchema } from './balance-certificate.js'
import { compileFormulas } from './impact-formulas.js'
import { literals } from './lean-values.js'

// The grammar is closed. Only approved names and exact numeric literals
// may be emitted into a regenerated proof.
export const defaultVelocityToleranceMmS = 1e-4
const law = z.enum(['normalClosure', 'coulomb', 'passivity'])
export const impactLaws = z
  .array(law)
  .min(1)
  .max(law.options.length)
  .refine((names) => new Set(names).size === names.length, 'Expected distinct impact laws')
export const impactReading = z.strictObject({
  coefficient: z.number().min(0).max(10),
  beforeMmS: vectorSchema,
  afterMmS: vectorSchema,
  impulsePerMassMmS: vectorSchema,
})
export type ImpactReading = z.output<typeof impactReading>
export function impactStatements(
  laws: z.output<typeof impactLaws>,
  sample: ImpactReading,
  velocityToleranceMmS = defaultVelocityToleranceMmS,
  { checks, constants } = compileFormulas(),
) {
  const vectors = [sample.beforeMmS, sample.afterMmS, sample.impulsePerMassMmS]
  const { scale, literal, vector } = literals([
    velocityToleranceMmS,
    sample.coefficient,
    ...vectors.flat(),
    ...constants,
  ])
  const values = [
    scale,
    literal(velocityToleranceMmS),
    literal(sample.coefficient),
    ...vectors.map(vector),
  ]
  return {
    formulaChecks: checks.map(({ name, velocityPower }) => ({ name, velocityPower })),
    statements: [
      `def measured : ImpactLaw.Reading := ⟨${values.join(', ')}⟩`,
      ...laws.map((name) => `theorem ${name}0 : ImpactLaw.${name} measured = true := by decide +kernel`),
      ...checks.map((x) => x.statement(literal)),
    ],
  }
}
