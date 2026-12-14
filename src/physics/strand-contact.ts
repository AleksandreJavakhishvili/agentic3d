import { Vector3 } from 'three'

// Two lengths, four world-space rest vectors, then current and previous
// positions of each mobile node.
export const layout = {
  stride: 26,
  baseIndex: 2,
  normalIndex: 5,
  jointTarget: 8,
  tipTarget: 11,
  joint: 14,
  tip: 20,
}
const { stride, baseIndex, joint, tip } = layout

export function strandContacts(data: Float64Array, radius: number) {
  const count = data.length / stride
  const order = Uint32Array.from({ length: 2 * count }, (_, i) => i)
  const bounds = new Float64Array(order.length * 6)
  const touched = new Uint8Array(count)
  const a = new Vector3(),
    b = new Vector3(),
    u = new Vector3(),
    v = new Vector3(),
    w = new Vector3(),
    n = new Vector3()
  let contactingStrands = 0
  function reset() {
    contactingStrands = 0
    touched.fill(0)
  }
  function mark(i: number) {
    if (!touched[i]) {
      touched[i] = 1
      contactingStrands++
    }
  }
  // Each link runs from the middle ring to a point (fixed root or tip).
  // Minimize |w+s*u-t*v|² - radius²*(2-s-t)² over the unit square.
  // Check each edge and the interior stationary point. This also catches
  // parallel overlaps where the nearest centerline points have zero width.
  let s = 0,
    t = 0,
    best = 0
  const rr = radius * radius
  function candidate(x: number, y: number) {
    const gap = n.copy(w).addScaledVector(u, x).addScaledVector(v, -y).lengthSq() - rr * (2 - x - y) ** 2
    if (gap < best) {
      best = gap
      s = x
      t = y
    }
  }
  function boundary(curvature: number, slope: number) {
    if (curvature <= 0) return curvature + 2 * slope < 0 ? 1 : 0
    return Math.min(1, Math.max(0, -slope / curvature))
  }
  function move(index: number, weight: number) {
    for (let k = 0; k < 3; k++) data[index + k] += weight * n.getComponent(k)
  }
  // Measure exactly the same tapered-link objective without moving any
  // nodes. One strand pair may have up to four overlapping link pairs.
  type Residual = {
    overlappingLinks: number
    maxSquaredDeficitMm2: number
    worstOverlap?: { firstLink: number; secondLink: number; s: number; t: number; depthMm: number }
  }
  function inspect() {
    const result: Residual = { overlappingLinks: 0, maxSquaredDeficitMm2: 0 }
    scan(result)
    return result
  }
  function project(i: number, j: number, residual?: Residual) {
    const ai = (i >> 1) * stride,
      bi = (j >> 1) * stride
    a.fromArray(data, ai + joint)
    b.fromArray(data, bi + joint)
    u.fromArray(data, ai + (i & 1 ? tip : baseIndex)).sub(a)
    v.fromArray(data, bi + (j & 1 ? tip : baseIndex)).sub(b)
    w.subVectors(a, b)
    const A = u.lengthSq() - rr,
      B = -u.dot(v) - rr,
      C = v.lengthSq() - rr,
      D = w.dot(u) + 2 * rr,
      E = -w.dot(v) + 2 * rr
    const det = A * C - B * B
    best = -rr * 1e-10
    if (det > 0 && A > 0) {
      const x = (B * E - C * D) / det,
        y = (B * D - A * E) / det
      if (x >= 0 && x <= 1 && y >= 0 && y <= 1) candidate(x, y)
    }
    candidate(0, boundary(C, E))
    candidate(1, boundary(C, E + B))
    candidate(boundary(A, D), 0)
    candidate(boundary(A, D + B), 1)
    if (best === -rr * 1e-10) return false
    if (residual) {
      residual.overlappingLinks++
      if (-best > residual.maxSquaredDeficitMm2) {
        residual.maxSquaredDeficitMm2 = -best
        const width = radius * (2 - s - t)
        residual.worstOverlap = {
          firstLink: i,
          secondLink: j,
          s,
          t,
          depthMm: width - n.copy(w).addScaledVector(u, s).addScaledVector(v, -t).length(),
        }
      }
      return true
    }
    n.copy(w).addScaledVector(u, s).addScaledVector(v, -t)
    const d = n.length()
    if (d < 1e-10) {
      n.crossVectors(u, v)
      if (n.lengthSq() < 1e-20) {
        if (Math.abs(u.x) < Math.abs(u.z)) n.set(0, u.z, -u.y)
        else n.set(-u.y, u.x, 0)
        if (!n.lengthSq()) n.set(1, 0, 0)
      }
    }
    const p = 1 - s,
      q = 1 - t,
      r = i & 1 ? s : 0,
      h = j & 1 ? t : 0
    n.setLength((radius * (p + q) - d) / (p * p + q * q + r * r + h * h))
    move(ai + joint, p)
    move(bi + joint, -q)
    if (r) move(ai + tip, r)
    if (h) move(bi + tip, -h)
    mark(i >> 1)
    mark(j >> 1)
    return true
  }
  function scan(residual?: Residual) {
    let dx = 0,
      dy = 0,
      dz = 0
    for (let i = 0; i < order.length; i++) {
      const offset = (i >> 1) * stride
      for (let k = 0; k < 3; k++) {
        const mid = data[offset + joint + k],
          end = data[offset + (i & 1 ? tip : baseIndex) + k]
        bounds[i * 6 + k] = Math.min(mid - radius, end)
        bounds[i * 6 + k + 3] = Math.max(mid + radius, end)
      }
      if (i % 2 === 0) {
        dx += Math.abs(data[offset + joint] - data[joint])
        dy += Math.abs(data[offset + joint + 1] - data[joint + 1])
        dz += Math.abs(data[offset + joint + 2] - data[joint + 2])
      }
    }
    const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2
    const y = (axis + 1) % 3,
      z = (axis + 2) % 3
    order.sort((i, j) => bounds[i * 6 + axis] - bounds[j * 6 + axis] || i - j)
    let changed = false
    for (let m = 0; m < order.length; m++) {
      const i = order[m],
        lo = i * 6
      for (let l = m + 1; l < order.length; l++) {
        const j = order[l],
          other = j * 6
        if (bounds[other + axis] > bounds[lo + axis + 3]) break
        if (
          i >> 1 === j >> 1 ||
          bounds[lo + y] > bounds[other + y + 3] ||
          bounds[other + y] > bounds[lo + y + 3] ||
          bounds[lo + z] > bounds[other + z + 3] ||
          bounds[other + z] > bounds[lo + z + 3]
        )
          continue
        if (project(i, j, residual)) changed = true
      }
    }
    return changed
  }
  return {
    pass: () => scan(),
    inspect,
    reset,
    get contactingStrands() {
      return contactingStrands
    },
  }
}
