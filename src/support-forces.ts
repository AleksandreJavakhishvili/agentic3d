import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three'
import { shortArcSpin } from './physics/impulse.js'

export function frictionDemand(normalN: number, shearN: number, staticFriction?: number) {
  if (![normalN, shearN].every(Number.isFinite)) throw Error('Invalid equilibrium force')
  const requiredFriction = normalN > 0 ? shearN / normalN : null
  if (requiredFriction !== null && !Number.isFinite(requiredFriction))
    throw Error('Invalid friction ratio')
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

// Estimate world angular velocity at the central sample using the
// opposite interval as weight. Euler's equation uses the central body axes.
function spinTorque(
  before: Quaternion,
  current: Quaternion,
  after: Quaternion,
  left: number,
  right: number,
  inertia: number[],
) {
  const { incoming: a, outgoing: b } = intervalSpins(before, current, after, left, right)
  const inverse = current.clone().invert()
  const omega = a
    .clone()
    .lerp(b, left / (left + right))
    .applyQuaternion(inverse)
  const alpha = b
    .sub(a)
    .multiplyScalar(2 / (left + right))
    .applyQuaternion(inverse)
  const tensor = new Matrix3().fromArray(inertia)
  const gyro = omega.clone().cross(omega.applyMatrix3(tensor))
  // kg mm²/s² to N mm
  return alpha.applyMatrix3(tensor).add(gyro).applyQuaternion(current).multiplyScalar(0.001)
}

// Each point can accelerate independently. Combining the positions first
// would discard the couple from opposite forces applied at different heights.
export function inertialReaction(
  before: LoadPose,
  current: LoadPose,
  after: LoadPose,
  masses: { kg: number; inertiaKgMm2?: number[] }[],
  planeZ: number,
  { gravityMmS2, staticFriction }: { gravityMmS2: number[]; staticFriction?: number },
) {
  const left = current.seconds - before.seconds,
    right = after.seconds - current.seconds
  if (!(left > 0 && right > 0)) throw Error('Invalid sample spacing')
  const origin = new Vector3(current.points[0].x, current.points[0].y, planeZ)
  let spin: Vector3 | undefined
  const force = new Vector3(),
    moment = new Vector3()
  for (const [i, p] of current.points.entries()) {
    const incoming = p.clone().sub(before.points[i]).divideScalar(left)
    const acceleration = after.points[i]
      .clone()
      .sub(p)
      .divideScalar(right)
      .sub(incoming)
      .multiplyScalar(2 / (left + right))
    const reaction = acceleration.sub(new Vector3(...gravityMmS2)).multiplyScalar(masses[i].kg / 1000)
    force.add(reaction)
    moment.add(p.clone().sub(origin).cross(reaction))
    const inertia = masses[i].inertiaKgMm2
    if (inertia) {
      spin ??= new Vector3()
      spin.add(
        spinTorque(
          before.orientations[i]!,
          current.orientations[i]!,
          after.orientations[i]!,
          left,
          right,
          inertia,
        ),
      )
    }
  }
  if (spin) moment.add(spin)
  const demand = frictionDemand(force.z, Math.hypot(force.x, force.y), staticFriction)
  if (!moment.toArray().every(Number.isFinite)) throw Error('Invalid reaction moment')
  const shearXYN: [number, number] = [force.x, force.y]
  const totals = { ...demand, shearXYN, ...(spin && { spinTorqueNmm: spin.toArray() }) }
  if (force.z <= 0)
    return {
      loadXY: null,
      reaction: { ...totals, yawMomentNmm: null, momentAtReferenceNmm: moment.toArray() },
    }
  // At the pressure center the resultant has no residual X or Y moment.
  const dx = -moment.y / force.z,
    dy = moment.x / force.z
  const loadXY: [number, number] = [origin.x + dx, origin.y + dy]
  const yawMomentNmm = moment.z - dx * force.y + dy * force.x
  if (![...loadXY, yawMomentNmm].every(Number.isFinite)) throw Error('Invalid inertial projection')
  return { loadXY, reaction: { ...totals, yawMomentNmm } }
}
