// A block covers 32 consecutive links in sweep order. Each transverse
// axis has inclusive masks for starts <= a bin and ends >= a bin.
// Rounding outward to bins can only admit extra pairs. The caller still
// checks the original bounds and visits surviving bits in order.
export function linkMasks(order: Uint32Array, bounds: Float64Array) {
  const size = 16
  const blocks = Math.ceil(order.length / 32)
  const masks = new Uint32Array(blocks * 4 * size)
  const bins = new Uint8Array(order.length * 4)
  function axis(k: number, base: number) {
    let lo = Infinity,
      hi = -Infinity
    for (let i = k; i < bounds.length; i += 6) {
      lo = Math.min(lo, bounds[i])
      hi = Math.max(hi, bounds[i + 3])
    }
    const scale = hi > lo ? size / (hi - lo) : 0
    for (let m = 0; m < order.length; m++) {
      const i = order[m] * 6 + k
      const start = Math.min(size - 1, Math.floor((bounds[i] - lo) * scale))
      const end = Math.min(size - 1, Math.floor((bounds[i + 3] - lo) * scale))
      const block = ((m >>> 5) * 4 + base) * size
      const bit = 1 << (m & 31)
      masks[block + start] |= bit
      masks[block + size + end] |= bit
      bins[m * 4 + base] = end
      bins[m * 4 + base + 1] = start
    }
    for (let b = base * size; b < masks.length; b += 4 * size) {
      for (let j = 1; j < size; j++) {
        masks[b + j] |= masks[b + j - 1]
        masks[b + 2 * size - 1 - j] |= masks[b + 2 * size - j]
      }
    }
  }
  return {
    rebuild(y: number, z: number) {
      masks.fill(0)
      axis(y, 0)
      axis(z, 2)
    },
    candidates(m: number, block: number) {
      const i = m * 4,
        b = block * 4 * size
      return (
        masks[b + bins[i]] &
        masks[b + size + bins[i + 1]] &
        masks[b + 2 * size + bins[i + 2]] &
        masks[b + 3 * size + bins[i + 3]]
      )
    },
  }
}
