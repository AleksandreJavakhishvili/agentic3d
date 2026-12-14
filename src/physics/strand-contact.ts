import type { strandReaction } from './strand-reaction.js'
import { strandEntry } from './strand-sweep.js'
import { linkMasks } from './link-masks.js'
import { type Matrix4, Vector3 } from 'three'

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
  driven?: Matrix4
  body?: number
  relativeMass?: number
  iterations: number
  ccd?: boolean
  velocity?: Float64Array
}

export function strandContacts(inputs: ContactLayer[], reaction?: ReturnType<typeof strandReaction>) {
  const continuous = inputs.some((layer) => layer.ccd)
  let count = 0
  const layers = inputs.map((input) => {
    const start = count
    count += input.data.length / stride
    return {
      ...input,
      inverseMass: 1 / (input.relativeMass ?? 1),
      start,
      previous: continuous || reaction ? new Float64Array(input.data.length) : undefined,
      sweptCorrections: 0,
      sweepLimitHits: 0,
      firstSweepFraction: 1,
      contactingStrands: 0,
      collisionPasses: 0,
      changed: false,
    }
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
  let substep = 0,
    substeps = 1
  function reset(clearSweeps = true) {
    reports = undefined
    for (const layer of layers) {
      if (clearSweeps) {
        layer.sweptCorrections = 0
        layer.sweepLimitHits = 0
        layer.firstSweepFraction = 1
      }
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
  const startA = new Vector3(),
    startB = new Vector3(),
    startU = new Vector3(),
    startV = new Vector3(),
    startW = new Vector3(),
    deltaU = new Vector3(),
    deltaV = new Vector3(),
    deltaW = new Vector3()
  function atTime(fraction: number) {
    u.copy(startU).addScaledVector(deltaU, fraction)
    v.copy(startV).addScaledVector(deltaV, fraction)
    w.copy(startW).addScaledVector(deltaW, fraction)
    return minimum()
  }
  function minimum() {
    const A = u.lengthSq() - ra * ra,
      B = -u.dot(v) - ra * rb,
      C = v.lengthSq() - rb * rb,
      D = w.dot(u) + ra * (ra + rb),
      E = -w.dot(v) + rb * (ra + rb)
    const tolerance = -(Math.min(ra, rb) ** 2) * 1e-10
    const det = A * C - B * B
    best = Infinity
    if (det > 0 && A > 0) {
      const x = (B * E - C * D) / det,
        y = (B * D - A * E) / det
      if (x >= 0 && x <= 1 && y >= 0 && y <= 1) candidate(x, y)
    }
    candidate(0, boundary(C, E))
    candidate(1, boundary(C, E + B))
    candidate(boundary(A, D), 0)
    candidate(boundary(A, D + B), 1)
    return best - tolerance
  }
  function speed(layer: Layer, i: number, weight: number, coupled: boolean) {
    const k = (i >> 1) * 6
    const middle = a.fromArray(layer.velocity!, k).dot(n)
    if (coupled) {
      if (!layer.driven) return middle * (1 - weight)
      const root = a.fromArray(layer.data, (i >> 1) * stride + baseIndex)
      const drift = root.sub(b.copy(root).applyMatrix4(layer.driven))
      return middle * (1 - weight) + drift.dot(n) * weight
    }
    const end =
      i & 1
        ? a.fromArray(layer.velocity!, k + 3).dot(n)
        : a
            .fromArray(layer.data, (i >> 1) * stride + baseIndex)
            .sub(b.fromArray(layer.previous!, (i >> 1) * stride + baseIndex))
            .dot(n)
    return middle * (1 - weight) + end * weight
  }
  function project(
    i: number,
    j: number,
    left: Layer,
    right: Layer,
    inspect: boolean,
    velocityPass: boolean,
  ) {
    const ai = (i >> 1) * stride,
      bi = (j >> 1) * stride
    ra = left.radius
    rb = right.radius
    a.fromArray(left.data, ai + joint)
    b.fromArray(right.data, bi + joint)
    u.fromArray(left.data, ai + (i & 1 ? tip : baseIndex)).sub(a)
    v.fromArray(right.data, bi + (j & 1 ? tip : baseIndex)).sub(b)
    w.subVectors(a, b)
    const sweep = velocityPass && (left.ccd || right.ccd)
    let fraction: number | undefined
    if (sweep) {
      const initialA = left.previous!,
        initialB = right.previous!
      startA.fromArray(initialA, ai + joint)
      startB.fromArray(initialB, bi + joint)
      startU.fromArray(initialA, ai + (i & 1 ? tip : baseIndex)).sub(startA)
      startV.fromArray(initialB, bi + (j & 1 ? tip : baseIndex)).sub(startB)
      startW.subVectors(startA, startB)
      deltaW.subVectors(w, startW)
      deltaU.subVectors(u, startU)
      deltaV.subVectors(v, startV)
      // Squared relative travel is convex in both link coordinates.
      // Its maximum over the unit square occurs at a corner.
      const travel = Math.sqrt(
        Math.max(
          deltaW.lengthSq(),
          n.copy(deltaW).add(deltaU).lengthSq(),
          n.copy(deltaW).sub(deltaV).lengthSq(),
          n.copy(deltaW).add(deltaU).sub(deltaV).lengthSq(),
        ),
      )
      const end = minimum()
      const start = atTime(0)
      const hit = strandEntry(atTime, travel, start, end)
      fraction = hit?.fraction
      if (hit?.limited) {
        left.sweepLimitHits++
        if (left !== right) right.sweepLimitHits++
      }
      if (fraction !== undefined) atTime(fraction)
      else {
        if (end >= 0) return false
        atTime(1)
      }
    } else if (minimum() >= 0) return false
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
    // A common mass scale cancels. Keep equal-mass arithmetic identical
    // even for non-unit weights, including all self contacts.
    const equal = left.inverseMass === right.inverseMass
    const invLeft = equal ? 1 : left.inverseMass
    const invRight = equal ? 1 : right.inverseMass
    const inverseEffectiveMass = invLeft * p * p + invRight * q * q + invLeft * r * r + invRight * h * h
    let distance = d
    if (fraction !== undefined) {
      // Preserve tangential displacement. Constrain only the remaining
      // approach along the incoming normal at the swept witness.
      n.normalize()
      distance += (1 - fraction) * (n.dot(deltaW) + s * n.dot(deltaU) - t * n.dot(deltaV))
      if (distance >= width(s, t)) return false
      for (const layer of left === right ? [left] : [left, right]) {
        layer.sweptCorrections++
        layer.firstSweepFraction = Math.min(layer.firstSweepFraction, (substep + fraction) / substeps)
      }
    }
    // Persistent overlaps can continue to close even without a new
    // swept entry. Resolve their approach at the current witness too.
    if ((fraction !== undefined || (velocityPass && reaction)) && left.velocity && right.velocity) {
      if (fraction === undefined) n.normalize()
      const first =
        !(i & 1) && reaction
          ? reaction.root(left.body, left.data, ai + baseIndex, s, left.name)
          : undefined
      const second =
        !(j & 1) && reaction
          ? reaction.root(right.body, right.data, bi + baseIndex, -t, right.name)
          : undefined
      const response =
        first || second
          ? reaction!.response(n, first, second, equal ? (left.relativeMass ?? 1) : 1)
          : undefined
      const approach =
        speed(left, i, s, !!first?.dynamic) -
        speed(right, j, t, !!second?.dynamic) +
        (response?.speed ?? 0)
      if (approach < 0) {
        const impulse = -approach / (inverseEffectiveMass + (response?.inverseMass ?? 0))
        response?.apply(impulse)
        const x = (i >> 1) * 6,
          y = (j >> 1) * 6
        move(left.velocity, x, invLeft * p * impulse)
        move(right.velocity, y, -invRight * q * impulse)
        if (r) move(left.velocity, x + 3, invLeft * r * impulse)
        if (h) move(right.velocity, y + 3, -invRight * h * impulse)
      }
    }
    n.setLength(((ra === rb ? ra * (p + q) : ra * p + rb * q) - distance) / inverseEffectiveMass)
    move(left.data, ai + joint, invLeft * p)
    move(right.data, bi + joint, -invRight * q)
    if (r) move(left.data, ai + tip, invLeft * r)
    if (h) move(right.data, bi + tip, -invRight * h)
    mark(left.start + (i >> 1))
    mark(right.start + (j >> 1))
    return true
  }
  function scan(iteration: number, inspect = false) {
    const velocityPass = !inspect && iteration === 0
    const continuousPass = continuous && velocityPass
    let dx = 0,
      dy = 0,
      dz = 0
    for (let i = 0; i < order.length; i++) {
      const { data, radius, start, previous } = owners[i >> 1]
      const offset = ((i >> 1) - start) * stride
      for (let k = 0; k < 3; k++) {
        const mid = data[offset + joint + k],
          end = data[offset + (i & 1 ? tip : baseIndex) + k]
        bounds[i * 6 + k] = Math.min(mid - radius, end)
        bounds[i * 6 + k + 3] = Math.max(mid + radius, end)
        if (previous && continuousPass) {
          const oldMid = previous[offset + joint + k],
            oldEnd = previous[offset + (i & 1 ? tip : baseIndex) + k]
          bounds[i * 6 + k] = Math.min(bounds[i * 6 + k], oldMid - radius, oldEnd)
          bounds[i * 6 + k + 3] = Math.max(bounds[i * 6 + k + 3], oldMid + radius, oldEnd)
        }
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
        if (project(i - 2 * left.start, j - 2 * right.start, left, right, inspect, velocityPass))
          changed = true
      }
    }
    return changed
  }
  return {
    reset,
    captureStart:
      continuous || reaction
        ? () => {
            for (const layer of layers) layer.previous!.set(layer.data)
          }
        : undefined,
    solve(correct: (index: number) => void, index = 0, count = 1) {
      substep = index
      substeps = count
      reset(index === 0)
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
        ...(continuous && {
          sweptCorrections: layer.sweptCorrections,
          sweepLimitHits: layer.sweepLimitHits,
          firstSweepFraction: layer.sweptCorrections ? layer.firstSweepFraction : null,
        }),
        collisionPasses: layer.collisionPasses,
        contactingStrands: layer.contactingStrands,
        ...structuredClone(reports.get(layer)!),
      }
    },
  }
}
