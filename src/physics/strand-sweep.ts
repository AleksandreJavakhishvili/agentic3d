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

// Blend the two separating planes at time u with weights 1-u and u.
// For each end of the link, the clearance bound is the chord between
// its two plane gaps minus u(1-u) times the change in projected travel.
// Both ends must pass for the same blend to cover the entire tapered link.
export function planeSpanClear(left: number, right: number, loss: number) {
  if (left < 0 || right < 0) return false
  return loss <= left + right || (Math.sqrt(left) + Math.sqrt(right)) ** 2 >= loss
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
  precisionBits = 24,
) {
  const inside = (s: T) => (typeof s === 'number' ? s : s.gap) < 0
  if (inside(start) || !travel) return
  let budget = 256
  // Any unresolved interval widens the bracket back to its left edge.
  // A later witness can still pin down entry within the requested accuracy.
  let lower = Infinity
  const precision = 2 ** -precisionBits
  function search(lo: number, hi: number, a: T, b: T, depth: number): number | undefined {
    if (!inside(b) && clear(a, b, hi - lo)) return
    const earliest = Math.min(lo, lower)
    // Refine a witnessed interval if an earlier unresolved sliver
    // would otherwise make the combined bracket wider than precision.
    const done =
      inside(b) && (hi - earliest <= precision || (depth >= precisionBits && lo - earliest >= precision))
    if (done || depth >= clearDepth || budget === 0) {
      lower = earliest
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
  if (lower === Infinity) return
  return { lower, fraction, limited: fraction === undefined || fraction - lower > precision }
}
