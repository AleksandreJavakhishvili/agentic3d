// For fixed link coordinates the relative center moves linearly in time.
// The squared gap equals its endpoint chord minus u(1-u) times squared
// relative travel. Endpoint minima and an upper travel bound therefore
// exclude a whole interval when sqrt(left) + sqrt(right) >= travel.
export function strandEntry(gap: (t: number) => number, travel: number, start: number, end: number) {
  return firstEntry(
    gap,
    travel,
    start,
    end,
    (a, b, width) => Math.sqrt(a) + Math.sqrt(b) >= width * travel,
  )
}

// Search left first. A negative gap witnesses penetration. The caller
// supplies a conservative exclusion test for two nonnegative samples.
export function firstEntry<T extends number | { gap: number }>(
  sample: (t: number) => T,
  travel: number,
  start: T,
  end: T,
  clear: (a: T, b: T, width: number) => boolean,
  clearDepth = 24,
) {
  const inside = (s: T) => (typeof s === 'number' ? s : s.gap) < 0
  if (inside(start) || !travel) return
  let budget = 256
  let limited = false
  function search(lo: number, hi: number, a: T, b: T, depth: number): number | undefined {
    if (!inside(b) && clear(a, b, hi - lo)) return
    if (depth >= (inside(b) ? 24 : clearDepth) || budget === 0) {
      if (!inside(b) || depth < 24) limited = true
      return inside(b) ? hi : undefined
    }
    budget--
    const mid = (lo + hi) * 0.5
    const value = sample(mid)
    const first = search(lo, mid, a, value, depth + 1)
    if (first !== undefined) return first
    return search(mid, hi, value, b, depth + 1)
  }
  const fraction = search(0, 1, start, end, 0)
  if (fraction !== undefined || limited) return { fraction, limited }
}
