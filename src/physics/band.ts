export function bandStride(band: number) {
  return 3 * band + 1
}

// Solve (A + U Vᵀ)x = rhs in place. A occupies the band, U is
// appended to each row, and changes holds the rows of V.
// A singular band or reduced system returns false.
// Store column j of row i at band + j - i. Row pivoting can double
// the upper bandwidth. Swap only the still-live portion of each row.
export function eliminateBand(
  matrix: Float64Array[],
  rhs: Float64Array,
  band: number,
  changes?: number[][],
) {
  const n = rhs.length
  const tail = bandStride(band),
    width = changes?.[0]?.length ?? 0
  for (let i = 0; i < n; i++) {
    const below = Math.min(band, n - 1 - i),
      right = Math.min(2 * band, n - 1 - i)
    const row = matrix[i]
    let pivot = 0
    for (let d = 1; d <= below; d++)
      if (Math.abs(matrix[i + d][band - d]) > Math.abs(matrix[i + pivot][band - pivot])) pivot = d
    if (!(Math.abs(matrix[i + pivot][band - pivot]) > 1e-13)) return false
    if (pivot) {
      const other = matrix[i + pivot]
      for (let k = band; k <= band + right; k++) {
        const value = row[k]
        row[k] = other[k - pivot]
        other[k - pivot] = value
      }
      for (let k = tail; k < tail + width; k++) {
        const value = row[k]
        row[k] = other[k]
        other[k] = value
      }
      ;[rhs[i], rhs[i + pivot]] = [rhs[i + pivot], rhs[i]]
    }
    for (let d = 1; d <= below; d++) {
      const other = matrix[i + d]
      const ratio = other[band - d] / row[band]
      if (ratio === 0) continue
      rhs[i + d] -= ratio * rhs[i]
      for (let k = tail; k < tail + width; k++) other[k] -= ratio * row[k]
      for (let k = band + 1; k <= band + right; k++) other[k - d] -= ratio * row[k]
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    const right = Math.min(2 * band, n - 1 - i)
    for (let d = 1; d <= right; d++) rhs[i] -= matrix[i][band + d] * rhs[i + d]
    for (let k = tail; k < tail + width; k++) {
      for (let d = 1; d <= right; d++) matrix[i][k] -= matrix[i][band + d] * matrix[i + d][k]
      matrix[i][k] /= matrix[i][band]
    }
    rhs[i] /= matrix[i][band]
    if (!Number.isFinite(rhs[i])) return false
  }
  if (!changes) return true
  // After band elimination x + W z = rhs, where z = changes^T x
  // is the shared body's velocity increment. Close the remaining equations.
  const reduced = Array.from({ length: width }, () => new Float64Array(bandStride(width - 1)))
  const z = new Float64Array(width)
  for (let i = 0; i < width; i++) {
    reduced[i][width - 1] = 1
    for (let j = 0; j < n; j++) {
      const v = changes[j][i]
      z[i] += v * rhs[j]
      for (let k = 0; k < width; k++) reduced[i][width - 1 + k - i] += v * matrix[j][tail + k]
    }
  }
  if (!eliminateBand(reduced, z, width - 1)) return false
  for (let j = 0; j < n; j++) {
    for (let k = 0; k < width; k++) rhs[j] -= matrix[j][tail + k] * z[k]
    if (!Number.isFinite(rhs[j])) return false
  }
  return true
}
