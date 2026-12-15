import { z } from 'zod'
import { id } from '../id.js'
import { type literals, vectorSchema as vec, solidShapes, orientationSchema } from './lean-values.js'

export const assembly = z.strictObject({
  centerLocalMm: vec,
  inertiaKgMm2: z.array(z.number()).length(9),
  parts: z
    .array(
      z.strictObject({
        name: id,
        shape: z.enum(solidShapes),
        dimensionsMm: vec,
        orientation: orientationSchema,
        centerLocalMm: vec,
        massKg: z.number().positive(),
        densityScale: z.number().positive().optional(),
      }),
    )
    .min(2)
    .max(64),
})

export type Assembly = z.output<typeof assembly>
export function matchingRoot(a: Assembly, name: string, shape: string, dimensions: number[]) {
  const root = a.parts.find((p) => p.name === name)
  return (
    root &&
    (root.densityScale ?? 1) === 1 &&
    root.shape === shape &&
    root.dimensionsMm.every((d, i) => d === dimensions[i]) &&
    root.orientation.every((n, i) => n === (i === 3 ? 1 : 0)) &&
    new Set(a.parts.map((p) => p.name)).size === a.parts.length
  )
}
export function assemblyValues(assembly: Assembly) {
  const values = [...assembly.centerLocalMm, ...assembly.inertiaKgMm2]
  for (const part of assembly.parts)
    values.push(
      part.densityScale ?? 1,
      part.massKg,
      ...part.dimensionsMm,
      ...part.centerLocalMm,
      ...part.orientation,
    )
  return values
}
export function assemblyDefinition(
  ref: string,
  assembly: Assembly,
  { vector, literal }: ReturnType<typeof literals>,
) {
  const { centerLocalMm, inertiaKgMm2, parts } = assembly
  const columns = [0, 3, 6].map((start) => vector(inertiaKgMm2.slice(start, start + 3)))
  const pieces = parts.map(
    (p) =>
      '⟨' +
      [
        solidShapes.indexOf(p.shape),
        vector(p.dimensionsMm),
        vector(p.centerLocalMm),
        vector(p.orientation.slice(0, 3)),
        literal(p.orientation[3]),
        literal(p.massKg),
        literal(p.densityScale ?? 1),
      ].join(',') +
      '⟩',
  )
  return (
    'def ' +
    ref +
    ' : Mechanical.Assembly := ⟨' +
    [vector(centerLocalMm), ...columns, '[' + pieces.join(',') + ']'].join(',') +
    '⟩'
  )
}
