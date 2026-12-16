import { Matrix4, Quaternion, Vector3 } from 'three'
import { fixedBatch } from './physics/rigid-runtime.js'
import { shortArcSpin } from './physics/impulse.js'

export function frictionDemand(normalN: number, shearN: number, staticFriction?: number) {
  if (![normalN, shearN].every(Number.isFinite)) throw Error('Invalid equilibrium force')
  const requiredFriction = normalN > 0 ? shearN / normalN : null
  if (requiredFriction !== null && !Number.isFinite(requiredFriction))
    throw Error('Invalid friction ratio')
  return frictionReport(normalN, shearN, requiredFriction, staticFriction)
}

function frictionReport(
  normalN: number,
  shearN: number,
  requiredFriction: number | null,
  staticFriction?: number,
) {
  return {
    normalN,
    shearN,
    requiredFriction,
    staticFriction,
    sliding:
      staticFriction === undefined || requiredFriction === null
        ? null
        : requiredFriction > staticFriction,
  }
}

// The second moment of mass C = trace(I)/2 * identity - I must be
// positive semidefinite. Test all principal minors in normalized units.
export function physicalInertia(values: number[]) {
  if (values.length !== 9 || !values.every(Number.isFinite)) return false
  const scale = Math.max(...values.map(Math.abs))
  if (!scale) return false
  const [a, b, c, d, e, f, g, h, i] = values.map((v) => v / scale)
  if (b !== d || c !== g || f !== h) return false
  const det = (x: number, y: number, z: number, off: number) =>
    x * y * z + 2 * off * b * c * f - x * f * f - y * c * c - z * b * b
  if (!(a > 0 && a * e > b * b && det(a, e, i, 1) > 0)) return false
  const half = (a + e + i) / 2
  const x = half - a,
    y = half - e,
    z = half - i
  return Math.min(x, y, z, x * y - b * b, x * z - c * c, y * z - f * f, det(x, y, z, -1)) >= -1e-14
}

export function rigidOrientation(transform: Matrix4, scales: Map<string, Vector3>, name: string) {
  const p = new Vector3(),
    q = new Quaternion(),
    scale = new Vector3()
  transform.decompose(p, q, scale)
  q.normalize()
  const original = scales.get(name) ?? scale
  const check = new Matrix4().compose(p, q, original)
  if (
    Math.min(...scale.toArray()) <= 0 ||
    transform.elements.some(
      (v, i) => !(Math.abs(v - check.elements[i]) <= 1e-7 * Math.max(1, Math.abs(v))),
    )
  )
    throw Error('Expected constant scale and no shear for rotating load ' + name)
  scales.set(name, original)
  return q
}

export type LoadPose = { seconds: number; points: Vector3[]; orientations: (Quaternion | undefined)[] }

export function intervalSpins(
  before: Quaternion,
  current: Quaternion,
  after: Quaternion,
  left: number,
  right: number,
) {
  const a = new Vector3(),
    b = new Vector3()
  const first = shortArcSpin(before, current, left, a)
  const second = shortArcSpin(current, after, right, b)
  if (Math.max(first, second) >= Math.PI - 1e-7)
    throw Error('Ambiguous half-turn. Sample rotation more frequently')
  return { incoming: a, outgoing: b }
}

type Mass = { kg: number; inertiaKgMm2?: number[] }
type InertialOptions = { gravityMmS2: number[]; staticFriction?: number }

const header = 21
const row = 32
const reactionErrors = [
  'Invalid reaction packet',
  'Invalid sample spacing',
  'Ambiguous half-turn. Sample rotation more frequently',
  'Invalid equilibrium force',
  'Invalid friction ratio',
  'Invalid reaction moment',
  'Invalid inertial projection',
]

// The audit owns one packet. Mass properties and gravity stay fixed while
// the three poses advance. Copy outputs so earlier reports remain independent.
export function inertialReactionBatch(
  masses: Mass[],
  planeZ: number,
  { gravityMmS2, staticFriction }: InertialOptions,
  module?: WebAssembly.Module,
) {
  const batch = fixedBatch('support_reaction_v1', header + row * masses.length, module)
  batch.packet[3] = planeZ
  batch.packet.set(gravityMmS2, 4)
  const spinning = masses.some((m) => m.inertiaKgMm2)
  masses.forEach(({ kg, inertiaKgMm2 }, i) => {
    const at = header + row * i
    batch.packet[at] = kg
    if (inertiaKgMm2) {
      batch.packet[at + 1] = 1
      batch.packet.set(inertiaKgMm2, at + 2)
    }
  })
  function write(pose: LoadPose, slot: number) {
    const packet = batch.packet
    packet[slot] = pose.seconds
    for (let i = 0; i < masses.length; i++) {
      const at = header + row * i
      pose.points[i].toArray(packet, at + 11 + slot * 3)
      if (packet[at + 1]) pose.orientations[i]!.toArray(packet, at + 20 + slot * 4)
    }
  }
  return (before: LoadPose, current: LoadPose, after: LoadPose) => {
    write(before, 0)
    write(current, 1)
    write(after, 2)
    const code = batch.run()
    if (code !== 0) throw Error(reactionErrors[-code - 1] ?? 'Invalid reaction packet')
    const p = batch.packet
    const demand = frictionReport(p[9], p[10], p[9] > 0 ? p[11] : null, staticFriction)
    const shearXYN: [number, number] = [p[7], p[8]]
    const spinTorqueNmm: [number, number, number] = [p[15], p[16], p[17]]
    const totals = { ...demand, shearXYN, ...(spinning && { spinTorqueNmm }) }
    if (p[9] <= 0) {
      const momentAtReferenceNmm: [number, number, number] = [p[12], p[13], p[14]]
      return {
        loadXY: null,
        reaction: { ...totals, yawMomentNmm: null, momentAtReferenceNmm },
      }
    }
    const loadXY: [number, number] = [p[18], p[19]]
    return { loadXY, reaction: { ...totals, yawMomentNmm: p[20] } }
  }
}

export function inertialReaction(
  before: LoadPose,
  current: LoadPose,
  after: LoadPose,
  masses: Mass[],
  planeZ: number,
  options: InertialOptions,
) {
  return inertialReactionBatch(masses, planeZ, options)(before, current, after)
}
