import { literals } from './lean-values.js'
import type { SweepSample } from './sphere-crossing.js'

// Keep the bracket tied to the recorded split. The prover reconstructs
// the polynomial from the binary inputs, independent of the root finder.
export function sweepPredicate({ p, v, a, radius, fraction }: SweepSample, normal?: number[]) {
  const lo = Math.max(0, fraction - 2 ** -26)
  const hi = Math.min(1, fraction + 2 ** -26)
  const { scale, literal } = literals([...p, ...v, ...a, radius, lo, hi, fraction, ...(normal ?? [])])
  const rational = (x: number) => `(${literal(x)} / ${scale})`
  const vector = (xs: number[]) => '⟨' + xs.map(rational).join(',') + '⟩'
  const args = [...[p, v, a].map(vector), ...[radius, lo, hi].map(rational)]
  return normal
    ? ['Sweep.observed', ...args, rational(fraction), vector(normal)].join(' ')
    : ['Sweep.accepts', ...args].join(' ')
}
