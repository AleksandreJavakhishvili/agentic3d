import { rotationAxis } from './rotation-axis.js'
import { z } from 'zod'
import { id } from '../id.js'
import { literals, vectorSchema as vec, solidShapes, orientationSchema } from './lean-values.js'

export const carrierMotionSchema = z.strictObject({
  velocityMmS: vec,
  spinRadS: vec,
  orientation: orientationSchema,
})
const spec = z.strictObject({
  rotationAxis: rotationAxis.optional(),
  mass: z.number().positive(),
  shape: z.enum(solidShapes),
  dimensions: vec,
  dt: z.number().positive(),
})
const layer = z.strictObject({ name: id, newtons: vec, torqueNmm: vec })
const reading = z.strictObject({
  reactionKgMm2S: vec.optional(),
  before: carrierMotionSchema,
  after: carrierMotionSchema,
  loads: z.array(layer).min(1).max(256),
})
export const carrierData = spec
  .extend({
    tick: z.int().positive(),
    body: id,
    substeps: z.int().min(1).max(8),
    samples: z
      .array(reading.extend({ substep: z.int().positive() }))
      .min(1)
      .max(8),
  })
  .superRefine(({ samples, substeps, rotationAxis }, ctx) => {
    if (samples.some((s) => !!s.reactionKgMm2S !== !!rotationAxis))
      ctx.addIssue({
        code: 'custom',
        message: 'Expected a reaction exactly when carrier rotation is constrained',
      })
    const names = samples[0]?.loads.map((l) => l.name) ?? []
    if (
      samples.length !== substeps ||
      new Set(names).size !== names.length ||
      samples.some(
        (s, index) =>
          s.substep !== index + 1 ||
          s.loads.length !== names.length ||
          s.loads.some((l, i) => l.name !== names[i]),
      )
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Expected every carrier substep with the same distinct layers',
      })
  })
export type CarrierData = z.output<typeof carrierData>
export type CarrierProbe = {
  tick: number
  name: string
  record: (
    sample: CarrierData['samples'][number],
    properties: z.output<typeof spec>,
    count: number,
  ) => void
}

export function motionLiteral(
  m: z.output<typeof carrierMotionSchema>,
  { literal, vector }: ReturnType<typeof literals>,
): string {
  return (
    '⟨' +
    [
      vector(m.velocityMmS),
      vector(m.spinRadS),
      vector(m.orientation.slice(0, 3)),
      literal(m.orientation[3]),
    ].join(',') +
    '⟩'
  )
}

// Only validated numbers enter the predicate. Preserve the per-layer
// values so the Lean kernel performs the sum, including cancellation.
export function carrierPredicate(
  { mass, shape, dimensions, dt, rotationAxis }: z.output<typeof spec>,
  { before, after, loads, reactionKgMm2S }: z.output<typeof reading>,
) {
  const values = [mass, dt, ...dimensions, ...(reactionKgMm2S ?? [])]
  for (const state of [before, after])
    values.push(...state.velocityMmS, ...state.spinRadS, ...state.orientation)
  for (const load of loads) values.push(...load.newtons, ...load.torqueNmm)
  const encoding = literals(values)
  const { scale, literal, vector } = encoding
  const list = loads.map((l) => '⟨' + vector(l.newtons) + ',' + vector(l.torqueNmm) + '⟩')
  return (
    (rotationAxis && reactionKgMm2S
      ? `ConstrainedCarrier.accepts .${rotationAxis} ${vector(reactionKgMm2S)} `
      : 'Carrier.accepts ') +
    [
      scale,
      literal(mass),
      literal(dt),
      solidShapes.indexOf(shape),
      vector(dimensions),
      motionLiteral(before, encoding),
      motionLiteral(after, encoding),
      '[' + list.join(',') + ']',
    ].join(' ')
  )
}
