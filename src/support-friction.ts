// At a vertex (x,y) one unit of normal force can supply any traction
// (u,v) in the unit disk. Its normalized yaw is x*v - y*u. Convex mixtures
// of those five coordinates encode pressure, shear and torque together.
type XY = [number, number]
type Atom = { point: XY; u: number; v: number; delta: number[]; weight: number }

function dot(a: number[], b: number[]) {
  let result = 0
  for (let i = 0; i < a.length; i++) result += a[i] * b[i]
  return result
}
function add(a: number[], b: number[], scale: number) {
  for (let i = 0; i < a.length; i++) a[i] += scale * b[i]
}

// Project the target onto the affine span by QR on at most five columns.
// The first vertex is the origin of the affine coordinates.
function affineWeights(active: Atom[]) {
  const origin = active[0].delta
  const basis: number[][] = [],
    columns: number[][] = []
  for (const atom of active.slice(1)) {
    const d = atom.delta.slice()
    add(d, origin, -1)
    const column = basis.map((q) => {
      const r = dot(q, d)
      add(d, q, -r)
      return r
    })
    // A second pass limits loss of orthogonality close to the cone boundary.
    basis.forEach((q, i) => {
      const correction = dot(q, d)
      add(d, q, -correction)
      column[i] += correction
    })
    const length = Math.sqrt(dot(d, d))
    if (length < 1e-13) return
    columns.push([...column, length])
    basis.push(d.map((x) => x / length))
  }
  const w = basis.map((q) => -dot(q, origin))
  for (let j = w.length - 1; j >= 0; j--) {
    w[j] /= columns[j][j]
    for (let i = 0; i < j; i++) w[i] -= columns[j][i] * w[j]
  }
  return [1 - w.reduce((s, v) => s + v, 0), ...w]
}

// Move toward the affine minimum until a normal force reaches zero.
// Dropping that vertex keeps the current point in the convex hull.
function reduce(active: Atom[]) {
  while (active.length) {
    const w = affineWeights(active)
    if (!w) return false
    let step = 1,
      leaving = -1
    for (let i = 0; i < w.length; i++) {
      if (w[i] >= 0) continue
      const t = active[i].weight / (active[i].weight - w[i])
      if (t <= step) {
        step = t
        leaving = i
      }
    }
    active.forEach((a, i) => (a.weight = Math.max(0, a.weight * (1 - step) + w[i] * step)))
    if (leaving < 0) return true
    active.splice(leaving, 1)
  }
  return false
}

export function checkFootprintFriction(
  polygon: XY[],
  pressure: XY,
  normalN: number,
  shearXYN: XY,
  yawNmm: number,
  mu: number,
) {
  const unresolved = { status: 'unresolved' as const }
  const capacity = normalN * mu
  const radius = polygon.reduce(
    (r, [x, y]) => Math.max(r, Math.hypot(x - pressure[0], y - pressure[1])),
    0,
  )
  if (!(radius > 0 && Number.isFinite(radius))) return unresolved
  if (mu === 0 && (yawNmm !== 0 || shearXYN.some((v) => v !== 0)))
    return { status: 'infeasible' as const }
  if (mu > 0 && !(capacity > 0 && Number.isFinite(radius * capacity))) return unresolved
  const target =
    mu === 0
      ? [0, 0, 0, 0, 0]
      : [0, 0, shearXYN[0] / capacity, shearXYN[1] / capacity, yawNmm / (capacity * radius)]
  if (!target.every(Number.isFinite)) return unresolved
  // Exactly on a convex edge, nonnegative normal forces elsewhere
  // would shift the pressure inward. Only its two ends can contribute.
  const edge = polygon.findIndex(([x, y], i) => {
    const [u, v] = polygon[(i + 1) % polygon.length]
    return (u - x) * (pressure[1] - y) === (v - y) * (pressure[0] - x)
  })
  const available = edge < 0 ? polygon : [polygon[edge], polygon[(edge + 1) % polygon.length]]
  const vertices = available.map((point) => ({
    point,
    x: (point[0] - pressure[0]) / radius,
    y: (point[1] - pressure[1]) / radius,
  }))
  const active: Atom[] = []
  const tolerance = 1e-9
  let direction = target.map((v) => -v)
  for (let iteration = 0; iteration < 96; iteration++) {
    // Minimize the separating functional exactly over each circular
    // friction cone section. No angular polygon approximation is needed.
    let best = Infinity,
      candidate: Atom | undefined
    for (const { point, x, y } of vertices) {
      const a = direction[2] - y * direction[4],
        b = direction[3] + x * direction[4]
      const length = mu === 0 ? 0 : Math.hypot(a, b)
      const score = x * direction[0] + y * direction[1] - length
      if (score >= best) continue
      best = score
      const u = length ? -a / length : 0,
        v = length ? -b / length : 0
      const delta = [x, y, u, v, x * v - y * u]
      add(delta, target, -1)
      candidate = { point, u, v, delta, weight: 0 }
    }
    if (!candidate) return unresolved
    const gap = best - dot(direction, target)
    const norm = Math.sqrt(dot(direction, direction))
    if (gap > tolerance * norm)
      return {
        status: 'infeasible' as const,
        separator: direction.map((v) => v / norm),
        gap: gap / norm,
        radiusMm: radius,
        ...(edge >= 0 && { edgeXY: available }),
      }
    active.push(candidate)
    if (!reduce(active)) return unresolved
    direction = [0, 0, 0, 0, 0]
    let sum = 0
    for (const atom of active) {
      add(direction, atom.delta, atom.weight)
      sum += atom.weight
    }
    const residual = Math.sqrt(dot(direction, direction))
    if (residual <= tolerance && Math.abs(sum - 1) <= tolerance) {
      const contacts = active
        .filter((a) => a.weight > 0)
        .map(({ point, u, v, weight }) => ({
          pointXY: point,
          forceN: [u * capacity * weight, v * capacity * weight, normalN * weight],
        }))
      return { status: 'feasible' as const, residual, contacts, radiusMm: radius }
    }
    if (active.length >= 6) return unresolved
  }
  return unresolved
}

// At zero yaw proportional traction suffices even at the shear limit.
// Solve only for the normal loads to avoid ill-conditioning at saturation.
export function proportionalContacts(polygon: XY[], pressure: XY, normalN: number, shearXYN: XY) {
  const result = checkFootprintFriction(polygon, pressure, normalN, [0, 0], 0, 0)
  if (result.status !== 'feasible') return { status: 'unresolved' as const }
  for (const c of result.contacts) {
    for (const k of [0, 1]) c.forceN[k] = shearXYN[k] * (c.forceN[2] / normalN)
  }
  return { status: result.status, contacts: result.contacts, radiusMm: result.radiusMm }
}
