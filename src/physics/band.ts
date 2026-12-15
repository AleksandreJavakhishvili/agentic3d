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
  direct: number[] = [],
) {
  const n = rhs.length
  if (!changes) return direct.length === 0 && eliminateLocal(matrix, rhs, band, 0)
  const tail = bandStride(band),
    width = changes[0].length
  const size = width + direct.length,
    center = size - 1
  const reduced = Array.from({ length: size }, () => new Float64Array(bandStride(center)))
  const z = new Float64Array(size)
  // Rows whose moving endpoints are all shared have no local velocity
  // response. Their diagonal block D (limits, compliance, friction)
  // couples only those rows. Move them to the reduced system intact.
  for (const [slot, i] of direct.entries()) {
    const r = width + slot
    z[r] = rhs[i]
    for (let k = 0; k < width; k++) {
      reduced[r][center + k - r] = matrix[i][tail + k]
      reduced[k][center + r - k] = -changes[i][k]
    }
    for (const [other, j] of direct.entries())
      if (Math.abs(j - i) <= band) reduced[r][center + other - slot] = matrix[i][band + j - i]
    // Direct equations retain the original mass scaling. Normalize
    // them before pivoting against the shared velocity equations.
    const scale = reduced[r].reduce((max, value) => Math.max(max, Math.abs(value)), 0)
    if (!(scale > 0)) return false
    for (let j = 0; j < reduced[r].length; j++) reduced[r][j] /= scale
    z[r] /= scale
    // A placeholder keeps the band's row indices stable.
    matrix[i].fill(0)
    matrix[i][band] = 1
    rhs[i] = 0
  }
  if (!eliminateLocal(matrix, rhs, band, width)) return false
  // Solve for shared velocity increments z and direct impulses d.
  // The local equations are now x + W z = rhs, so the top block is
  // (I + VᵀW) z - V_directᵀ d = Vᵀ rhs. The lower block is U_direct z + D d.
  for (let i = 0; i < width; i++) {
    reduced[i][center] = 1
    for (let j = 0; j < n; j++) {
      const v = changes[j][i]
      if (v === 0) continue
      z[i] += v * rhs[j]
      for (let k = 0; k < width; k++) reduced[i][center + k - i] += v * matrix[j][tail + k]
    }
  }
  if (!eliminateBand(reduced, z, center)) return false
  for (let j = 0; j < n; j++) {
    for (let k = 0; k < width; k++) rhs[j] -= matrix[j][tail + k] * z[k]
    if (!Number.isFinite(rhs[j])) return false
  }
  for (const [slot, i] of direct.entries()) rhs[i] = z[width + slot]
  return true
}

function eliminateLocal(matrix: Float64Array[], rhs: Float64Array, band: number, width: number) {
  const n = rhs.length,
    tail = bandStride(band)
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
  return true
}
