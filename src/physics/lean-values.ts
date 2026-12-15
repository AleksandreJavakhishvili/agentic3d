import { scaledIntegers } from './dyadic.js'
import { z } from 'zod'
export const vectorSchema = z.tuple([z.number(), z.number(), z.number()])
export const orientationSchema = z.tuple([z.number(), z.number(), z.number(), z.number()])
export const solidShapes = ['box', 'sphere', 'cylinder'] as const

export function literals(values: number[]) {
  const { ints, shift } = scaledIntegers(values)
  const lookup = new Map(values.map((value, i) => [value, ints[i]]))
  function integer(value: number) {
    const encoded = lookup.get(value)
    if (encoded === undefined) throw Error('Missing scaled observation')
    return encoded
  }
  function literal(value: number) {
    const n = integer(value)
    return n < 0n ? `(${n})` : String(n)
  }
  const vector = (v: number[]) => '⟨' + v.map(literal).join(', ') + '⟩'
  const rotation = (q: number[]) => '⟨' + vector(q.slice(0, 3)) + ',' + literal(q[3]) + '⟩'
  return { scale: String(1n << BigInt(shift)), literal, vector, rotation, integer, shift }
}
