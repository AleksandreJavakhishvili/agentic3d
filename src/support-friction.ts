import { fixedBatch } from './physics/rigid-runtime.js'
type XY = [number, number]
type Patch = { object?: string; points: XY[]; cap: number }
export function checkFootprintFriction(
  polygon: XY[],
  pressure: XY,
  normalN: number,
  shearXYN: XY,
  yawNmm: number,
  mu: number,
  module?: WebAssembly.Module,
  patches?: Patch[],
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
  // Exactly on a convex edge, nonnegative normal forces elsewhere
  // would shift the pressure inward. Only its two ends can contribute.
  const edge = polygon.findIndex(([x, y], i) => {
    const [u, v] = polygon[(i + 1) % polygon.length]
    return (u - x) * (pressure[1] - y) === (v - y) * (pressure[0] - x)
  })
  const available = edge < 0 ? polygon : [polygon[edge], polygon[(edge + 1) % polygon.length]]
  const groups: Patch[] = patches ?? [{ points: available, cap: 1 }]
  const size = 9 + groups.reduce((n, g) => n + 2 + g.points.length * 2, 0)
  const batch = fixedBatch('support_friction_v1', Math.max(size, 8 + 30 * groups.length), module)
  batch.packet.set([...pressure, normalN, ...shearXYN, yawNmm, mu, radius, groups.length])
  let at = 9
  for (const g of groups) {
    batch.packet.set([g.cap, g.points.length], at)
    at += 2
    for (const point of g.points) {
      batch.packet.set(point, at)
      at += 2
    }
  }
  if (batch.run()) return unresolved
  const out = batch.packet
  if (out[0] === -1)
    return {
      status: 'infeasible' as const,
      separator: Array.from(out.subarray(2, 7)),
      gap: out[1],
      radiusMm: radius,
      ...(patches && { threshold: out[8], bounds: Array.from(out.subarray(9, 9 + groups.length)) }),
      ...(!patches && edge >= 0 && { edgeXY: available }),
    }
  if (out[0] !== 1) return unresolved
  const contacts = Array.from({ length: out[7] }, (_, i) => {
    const j = 8 + 5 * i
    const g = groups[out[j]]
    return {
      pointXY: g.points[out[j + 1]],
      forceN: Array.from(out.subarray(j + 2, j + 5)),
      ...(g.object && { object: g.object }),
    }
  })
  return { status: 'feasible' as const, residual: out[1], contacts, radiusMm: radius }
}

// At zero yaw proportional traction suffices even at the shear limit.
// Solve only for the normal loads to avoid ill-conditioning at saturation.
export function proportionalContacts(
  polygon: XY[],
  pressure: XY,
  normalN: number,
  shearXYN: XY,
  patches?: Patch[],
  module?: WebAssembly.Module,
) {
  const result = checkFootprintFriction(polygon, pressure, normalN, [0, 0], 0, 0, module, patches)
  if (result.status !== 'feasible') return { status: 'unresolved' as const }
  for (const c of result.contacts) {
    for (const k of [0, 1]) c.forceN[k] = shearXYN[k] * (c.forceN[2] / normalN)
  }
  return { status: result.status, contacts: result.contacts, radiusMm: result.radiusMm }
}
