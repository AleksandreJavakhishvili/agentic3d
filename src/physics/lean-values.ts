import { z } from 'zod'
export const vectorSchema = z.tuple([z.number(), z.number(), z.number()])
export const orientationSchema = z.tuple([z.number(), z.number(), z.number(), z.number()])
export const solidShapes = ['box', 'sphere', 'cylinder'] as const

// Decode each finite binary64 value without a decimal round trip. A shared
// power of two handles very small components, including subnormals.
export function literals(values: number[]) {
  const view = new DataView(new ArrayBuffer(8))
  const terms = values.map((x) => {
    if (!Number.isFinite(x)) throw Error('Nonfinite contact observation')
    view.setFloat64(0, x)
    const bits = view.getBigUint64(0)
    const exponent = Number((bits >> 52n) & 2047n)
    const fraction = bits & ((1n << 52n) - 1n)
    const significand = exponent ? (1n << 52n) + fraction : fraction
    return {
      integer: x < 0 ? -significand : significand,
      power: x === 0 ? 0 : Math.max(1, exponent) - 1075,
    }
  })
  const shift = Math.max(64, ...terms.map((t) => -t.power))
  const ints = terms.map((t) => t.integer << BigInt(shift + t.power))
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
  return { scale: String(1n << BigInt(shift)), literal, vector, integer, shift }
}
