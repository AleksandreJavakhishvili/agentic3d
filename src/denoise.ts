/** Filter normalized linear RGB. Alpha is a sample count, with zero meaning unknown. */
export function denoise(data: Float32Array, width: number, height: number): Float32Array {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 0 ||
    height < 0 ||
    data.length !== width * height * 4
  ) {
    throw new RangeError('Expected one RGBA tuple per pixel')
  }
  if (!data.length) return new Float32Array()

  // Two dilated bilateral passes cover a 7x7 footprint with just 16 neighbors.
  const fine = new Float32Array(data.length)
  const result = new Float32Array(data.length)
  filter(data, fine, width, height, 1, 0.13)
  filter(fine, result, width, height, 2, 0.018)
  return result
}

function filter(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  step: number,
  bandwidth: number,
) {
  // Average nearby dark samples more freely. At distance two the input
  // is already filtered, so tighten the range to protect silhouette detail.
  const floor = step === 1 ? 0.065 : 0.012
  const stride = width * 4
  for (let y = 0; y < height; y++) {
    const top = y >= step ? -step * stride : 0
    const bottom = y + step < height ? step * stride : 0
    for (let x = 0; x < width; x++) {
      const i = y * stride + 4 * x
      const r = src[i],
        g = src[i + 1],
        b = src[i + 2]
      const energy = r * r + g * g + b * b
      // Binomial spatial weights. Only the first pass has independent sample counts.
      let total = step === 1 ? 4 * (src[i + 3] || 1) : 4
      let red = 0,
        green = 0,
        blue = 0
      const left = x >= step ? -step * 4 : 0
      const right = x + step < width ? step * 4 : 0
      for (let dy = top; dy <= bottom; dy += step * stride) {
        for (let dx = left; dx <= right; dx += step * 4) {
          if (!dx && !dy) continue
          const j = i + dy + dx
          const nr = src[j],
            ng = src[j + 1],
            nb = src[j + 2]
          const dr = nr - r,
            dg = ng - g,
            db = nb - b
          // Relative RGB distance protects equal-luminance color boundaries.
          // A small floor lets near-black noise average out.
          const distance =
            (dr * dr + dg * dg + db * db) / (bandwidth * (energy + nr * nr + ng * ng + nb * nb + floor))
          const squared = distance * distance
          const spatial = dx && dy ? 1 : 2
          const weight = (spatial * (step === 1 ? src[j + 3] || 1 : 1)) / (1 + squared * squared)
          total += weight
          red += weight * dr
          green += weight * dg
          blue += weight * db
        }
      }
      dst[i] = r + red / total
      dst[i + 1] = g + green / total
      dst[i + 2] = b + blue / total
      dst[i + 3] = src[i + 3]
    }
  }
}
