import { linkMasks } from './link-masks.js'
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

type ContactLayer = {
  name: string
  data: Float64Array
  radius: number
  selfCollision: boolean
  iterations: number
}

export function strandContacts(inputs: ContactLayer[]) {
  let count = 0
  const layers = inputs.map((input) => {
    const start = count
    count += input.data.length / stride
    return { ...input, start, contactingStrands: 0, collisionPasses: 0, changed: false }
  })
  type Layer = (typeof layers)[number]
  const owners = new Array<Layer>(count)
  for (const layer of layers) owners.fill(layer, layer.start, layer.start + layer.data.length / stride)
  const origin = layers[0].data
  const order = Uint32Array.from({ length: 2 * count }, (_, i) => i)
  const bounds = new Float64Array(order.length * 6)
  const masks = order.length >= 2048 ? linkMasks(order, bounds) : undefined
  const touched = new Uint8Array(count)
  const a = new Vector3(),
    b = new Vector3(),
    u = new Vector3(),
    v = new Vector3(),
    w = new Vector3(),
    n = new Vector3()
  let reports: Map<Layer, Residual> | undefined
  function reset() {
    reports = undefined
    for (const layer of layers) {
      layer.contactingStrands = 0
      layer.collisionPasses = 0
    }
    touched.fill(0)
  }
  function mark(i: number) {
    const layer = owners[i]
    layer.changed = true
    if (!touched[i]) {
      touched[i] = 1
      layer.contactingStrands++
    }
  }
  // Each link runs from the middle ring to a point (fixed root or tip).
  // Minimize |w+s*u-t*v|² - (ra*(1-s)+rb*(1-t))² over the unit square.
  // Check each edge and the interior stationary point. This also catches
  // parallel overlaps where the nearest centerline points have zero width.
  let s = 0,
    t = 0,
    best = 0
  let ra = 0,
    rb = 0
  function width(x: number, y: number) {
    return ra === rb ? ra * (2 - x - y) : ra * (1 - x) + rb * (1 - y)
  }
  function candidate(x: number, y: number) {
    const gap =
      n.copy(w).addScaledVector(u, x).addScaledVector(v, -y).lengthSq() -
      (ra === rb ? ra * ra * (2 - x - y) ** 2 : width(x, y) ** 2)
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
  function move(data: Float64Array, index: number, weight: number) {
    for (let k = 0; k < 3; k++) data[index + k] += weight * n.getComponent(k)
  }
  // Measure exactly the same tapered-link objective without moving any
  // nodes. One strand pair may have up to four overlapping link pairs.
  type Residual = {
    crossLayerLinks: number
    overlappingLinks: number
    maxSquaredDeficitMm2: number
    worstOverlap?: {
      secondLayer?: string
      firstLink: number
      secondLink: number
      s: number
      t: number
      depthMm: number
    }
  }
  function record(
    residual: Residual,
    firstLink: number,
    secondLink: number,
    x: number,
    y: number,
    secondLayer?: string,
  ) {
    residual.overlappingLinks++
    if (secondLayer) residual.crossLayerLinks++
    if (-best <= residual.maxSquaredDeficitMm2) return
    residual.maxSquaredDeficitMm2 = -best
    residual.worstOverlap = {
      firstLink,
      secondLink,
      s: x,
      t: y,
      ...(secondLayer ? { secondLayer } : {}),
      depthMm: width(s, t) - n.copy(w).addScaledVector(u, s).addScaledVector(v, -t).length(),
    }
  }
  function project(i: number, j: number, left: Layer, right: Layer, inspect: boolean) {
    const ai = (i >> 1) * stride,
      bi = (j >> 1) * stride
    ra = left.radius
    rb = right.radius
    a.fromArray(left.data, ai + joint)
    b.fromArray(right.data, bi + joint)
    u.fromArray(left.data, ai + (i & 1 ? tip : baseIndex)).sub(a)
    v.fromArray(right.data, bi + (j & 1 ? tip : baseIndex)).sub(b)
    w.subVectors(a, b)
    const A = u.lengthSq() - ra * ra,
      B = -u.dot(v) - ra * rb,
      C = v.lengthSq() - rb * rb,
      D = w.dot(u) + ra * (ra + rb),
      E = -w.dot(v) + rb * (ra + rb)
    const tolerance = -(Math.min(ra, rb) ** 2) * 1e-10
    const det = A * C - B * B
    best = tolerance
    if (det > 0 && A > 0) {
      const x = (B * E - C * D) / det,
        y = (B * D - A * E) / det
      if (x >= 0 && x <= 1 && y >= 0 && y <= 1) candidate(x, y)
    }
    candidate(0, boundary(C, E))
    candidate(1, boundary(C, E + B))
    candidate(boundary(A, D), 0)
    candidate(boundary(A, D + B), 1)
    if (best === tolerance) return false
    if (inspect) {
      record(reports!.get(left)!, i, j, s, t, left === right ? undefined : right.name)
      if (left !== right) record(reports!.get(right)!, j, i, t, s, left.name)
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
    n.setLength(((ra === rb ? ra * (p + q) : ra * p + rb * q) - d) / (p * p + q * q + r * r + h * h))
    move(left.data, ai + joint, p)
    move(right.data, bi + joint, -q)
    if (r) move(left.data, ai + tip, r)
    if (h) move(right.data, bi + tip, -h)
    mark(left.start + (i >> 1))
    mark(right.start + (j >> 1))
    return true
  }
  function scan(iteration: number, inspect = false) {
    let dx = 0,
      dy = 0,
      dz = 0
    for (let i = 0; i < order.length; i++) {
      const { data, radius, start } = owners[i >> 1]
      const offset = ((i >> 1) - start) * stride
      for (let k = 0; k < 3; k++) {
        const mid = data[offset + joint + k],
          end = data[offset + (i & 1 ? tip : baseIndex) + k]
        bounds[i * 6 + k] = Math.min(mid - radius, end)
        bounds[i * 6 + k + 3] = Math.max(mid + radius, end)
      }
      if (i % 2 === 0) {
        dx += Math.abs(data[offset + joint] - origin[joint])
        dy += Math.abs(data[offset + joint + 1] - origin[joint + 1])
        dz += Math.abs(data[offset + joint + 2] - origin[joint + 2])
      }
    }
    const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2
    const y = (axis + 1) % 3,
      z = (axis + 2) % 3
    order.sort((i, j) => bounds[i * 6 + axis] - bounds[j * 6 + axis] || i - j)
    masks?.rebuild(y, z)
    let changed = false
    for (let m = 0; m < order.length; m++) {
      const i = order[m],
        lo = i * 6
      let remaining = 0
      let l = m
      while (++l < order.length) {
        if (masks) {
          if (!remaining) {
            let block = l >>> 5
            remaining = masks.candidates(m, block) & (-1 << (l & 31))
            while (!remaining) {
              const start = ++block * 32
              if (start >= order.length || bounds[order[start] * 6 + axis] > bounds[lo + axis + 3]) break
              remaining = masks.candidates(m, block)
            }
            if (!remaining) break
            l = block * 32
          }
          l = (l & ~31) + 31 - Math.clz32(remaining & -remaining)
          remaining &= remaining - 1
        }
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
        const left = owners[i >> 1],
          right = owners[j >> 1]
        if (left === right && !left.selfCollision) continue
        if (!inspect && (iteration >= left.iterations || iteration >= right.iterations)) continue
        if (project(i - 2 * left.start, j - 2 * right.start, left, right, inspect)) changed = true
      }
    }
    return changed
  }
  return {
    reset,
    solve(correct: (index: number) => void) {
      reset()
      const cap = layers.reduce((n, l) => Math.max(n, l.iterations), 0)
      for (let pass = 0; pass < cap && scan(pass); pass++) {
        layers.forEach((layer, i) => {
          if (!layer.changed) return
          layer.collisionPasses++
          correct(i)
          layer.changed = false
        })
      }
    },
    summary(index: number) {
      if (!reports) {
        reports = new Map(
          layers.map((layer) => [
            layer,
            { crossLayerLinks: 0, overlappingLinks: 0, maxSquaredDeficitMm2: 0 },
          ]),
        )
        scan(0, true)
      }
      const layer = layers[index]
      return {
        collisionPasses: layer.collisionPasses,
        contactingStrands: layer.contactingStrands,
        ...structuredClone(reports.get(layer)!),
      }
    },
  }
}
