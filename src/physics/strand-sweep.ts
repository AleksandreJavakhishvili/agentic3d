// For fixed link coordinates the relative center moves linearly in time.
// The squared gap equals its endpoint chord minus u(1-u) times squared
// relative travel. Endpoint minima and an upper travel bound therefore
// exclude a whole interval when sqrt(left) + sqrt(right) >= travel.
// Gaps are shifted by the same tiny tolerance as the discrete solver.
export function strandEntry(gap: (t: number) => number, travel: number, start: number, end: number) {
  if (start < 0 || !travel) return
  let budget = 256
  let limited = false
  function search(lo: number, hi: number, a: number, b: number, depth: number): number | undefined {
    if (b >= 0 && Math.sqrt(a) + Math.sqrt(b) >= (hi - lo) * travel) return
    if (depth === 24 || budget === 0) {
      if (b >= 0 || depth < 24) limited = true
      return b < 0 ? hi : undefined
    }
    budget--
    const mid = (lo + hi) * 0.5
    const value = gap(mid)
    const first = search(lo, mid, a, value, depth + 1)
    if (first !== undefined) return first
    return search(mid, hi, value, b, depth + 1)
  }
  const fraction = search(0, 1, start, end, 0)
  if (fraction !== undefined || limited) return { fraction, limited }
}
