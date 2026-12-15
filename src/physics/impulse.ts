import { atSpeed, type Restitution } from './restitution.js'
import type { PhysicsInput, Solver } from '../physics.js'
import { type Matrix3, Quaternion, Vector3 } from 'three'

/** World spin along the shortest arc. Return the unsigned angle for sweep bounds. */
export function shortArcSpin(start: Quaternion, end: Quaternion, dt: number, spin: Vector3) {
  const delta = end.clone().multiply(start.clone().invert())
  spin.set(delta.x, delta.y, delta.z)
  const angle = 2 * Math.atan2(spin.length(), Math.abs(delta.w))
  spin.normalize().multiplyScalar((delta.w < 0 ? -angle : angle) / dt)
  return angle
}

export function carrierMotion({ velocity, spin, orientation }: ReturnType<Solver['motion']>) {
  return {
    velocityMmS: velocity.toArray(),
    spinRadS: spin.toArray(),
    orientation: orientation.toArray(),
  }
}

type Body = {
  spinAxis?: Vector3
  invMass: number
  inverseTensor?: Matrix3
  tensor?: Matrix3
  invInertia: Vector3
  position: Vector3
  velocity: Vector3
  spin: Vector3
  inverse: Quaternion
  orientation: Quaternion
  radius: number
}

// The largest diagonal entry is exact for primitives. For an assembly
// the Frobenius norm bounds the largest eigenvalue.
export function inverseInertiaBound(body: Pick<Body, 'inverseTensor' | 'invInertia'>) {
  const { inverseTensor, invInertia } = body
  return inverseTensor
    ? Math.hypot(...inverseTensor.elements)
    : Math.max(invInertia.x, invInertia.y, invInertia.z)
}

export function spinMomentum(b: Pick<Body, 'tensor' | 'invInertia'>, local: Vector3) {
  return b.tensor ? local.applyMatrix3(b.tensor) : local.divide(b.invInertia)
}
// At a fixed pose the angular momentum change is I_world times the
// spin change, including off-axis components for asymmetric bodies.
export function angularChange(
  body: Pick<Body, 'tensor' | 'invInertia'>,
  orientation: Quaternion,
  before: number[],
  after: Vector3,
) {
  const delta = after
    .clone()
    .sub(new Vector3(...before))
    .applyQuaternion(orientation.clone().invert())
  return spinMomentum(body, delta).applyQuaternion(orientation)
}
export function angularVelocity(b: Pick<Body, 'inverseTensor' | 'invInertia'>, local: Vector3) {
  return b.inverseTensor ? local.applyMatrix3(b.inverseTensor) : local.multiply(b.invInertia)
}
// For a world-axis constraint, the local direction of the axis stays constant.
export function axialInertia(
  body: Pick<Body, 'tensor' | 'invInertia'>,
  axis: Vector3,
  inverse: Quaternion,
) {
  const local = axis.clone().applyQuaternion(inverse)
  return local.dot(spinMomentum(body, local.clone()))
}
export function torque(body: Body, moment: Vector3) {
  // A constrained rotor has scalar inertia uᵀ I u about its world axis.
  // Projecting the unconstrained acceleration gives the wrong result for tilted bodies.
  if (body.spinAxis) {
    const axis = body.spinAxis
    const load = axis.dot(moment)
    if (!load) return new Vector3()
    return axis.clone().multiplyScalar(load / axialInertia(body, axis, body.inverse))
  }
  return angularVelocity(body, moment.clone().applyQuaternion(body.inverse)).applyQuaternion(
    body.orientation,
  )
}
export function bodyProperties({ config, half, assembly }: PhysicsInput['instances'][number]) {
  const props = massProperties(config, half)
  if (!assembly) return props
  const { tensor, inverseTensor, bound, size } = assembly
  return { ...props, tensor, inverseTensor, bound, size, radius: 0, cylinder: false }
}

export function massProperties(config: PhysicsInput['instances'][number]['config'], half: Vector3) {
  const radius = config.shape === 'sphere' ? Math.max(half.x, half.y, half.z) : 0
  const dynamic = config.type === 'dynamic'
  const invMass = dynamic ? 1 / config.mass : 0
  const { x, y, z } = half
  const cylinder = config.shape === 'cylinder'
  const r = Math.max(x, y)
  // Principal inverse moments of a uniform solid cylinder about local Z.
  const transverse = (12 * invMass) / (3 * r * r + 4 * z * z)
  const invInertia = !dynamic
    ? new Vector3()
    : radius
      ? new Vector3().setScalar((2.5 * invMass) / (radius * radius))
      : cylinder
        ? new Vector3(transverse, transverse, (2 * invMass) / (r * r))
        : new Vector3(
            (3 * invMass) / (y * y + z * z),
            (3 * invMass) / (x * x + z * z),
            (3 * invMass) / (x * x + y * y),
          )

  const axis = dynamic && config.rotationAxis
  const spinAxis = axis ? new Vector3(+(axis === 'x'), +(axis === 'y'), +(axis === 'z')) : undefined
  return {
    spinAxis,
    radius,
    cylinder,
    invMass,
    invInertia,
    bound: radius || (cylinder ? Math.hypot(r, z) : half.length()),
    size: radius || (cylinder ? Math.min(r, z) : Math.min(x, y, z)),
  }
}
// Keep the same addition order as two Vector3.addScaledVector calls.
function addPair(v: Vector3, u: Vector3, x: number, w: Vector3, y: number) {
  v.x = v.x + u.x * x + w.x * y
  v.y = v.y + u.y * x + w.y * y
  v.z = v.z + u.z * x + w.z * y
}
// Keep the hot relaxation methods shared across rows. Contacts and
// springs both read the same accumulated scalar impulse.
class ImpulseRow {
  private readonly crossA: Vector3
  private readonly crossB: Vector3
  private readonly spinA: Vector3
  private readonly spinB: Vector3
  readonly mass: number
  private accumulated = 0
  constructor(
    readonly a: Body,
    readonly b: Body,
    ra: Vector3,
    rb: Vector3,
    private readonly axis: Vector3,
    angular?: Vector3,
  ) {
    this.crossA = angular ?? new Vector3().crossVectors(ra, axis)
    this.crossB = angular ?? new Vector3().crossVectors(rb, axis)
    this.spinA = torque(a, this.crossA)
    this.spinB = torque(b, this.crossB)
    this.mass =
      1 /
      ((angular ? 0 : a.invMass + b.invMass) + this.crossA.dot(this.spinA) + this.crossB.dot(this.spinB))
  }
  // Relative speed induced here by one unit of impulse on another row.
  // Both linear and angular responses change sign at the second endpoint.
  response(other: ImpulseRow, omit?: ReadonlySet<Body>) {
    const dot = this.axis.dot(other.axis)
    let value = 0
    if (this.a === other.a && !omit?.has(this.a))
      value += this.a.invMass * dot + this.crossA.dot(other.spinA)
    if (this.a === other.b && !omit?.has(this.a))
      value -= this.a.invMass * dot + this.crossA.dot(other.spinB)
    if (this.b === other.a && !omit?.has(this.b))
      value -= this.b.invMass * dot + this.crossB.dot(other.spinA)
    if (this.b === other.b && !omit?.has(this.b))
      value += this.b.invMass * dot + this.crossB.dot(other.spinB)
    return value
  }
  // A shared body contributes J_i M^-1 J_j^T to each pair of rows.
  // Split this product into a speed projection and an impulse response.
  bodyFactors(body: Body) {
    const sign = body === this.a ? 1 : body === this.b ? -1 : 0
    const arm = sign === 1 ? this.crossA : this.crossB
    const spin = sign === 1 ? this.spinA : this.spinB
    const linear = this.axis.toArray().map((x) => sign * x)
    return {
      project: [...linear, ...arm.toArray().map((x) => sign * x)],
      change: [...linear.map((x) => body.invMass * x), ...spin.toArray().map((x) => sign * x)],
    }
  }
  speed(a = this.a, b = this.b) {
    const { axis, crossA, crossB } = this
    return a.velocity.dot(axis) - b.velocity.dot(axis) + a.spin.dot(crossA) - b.spin.dot(crossB)
  }
  // Dot a unit contact impulse with the endpoint response to a joint
  // impulse. Reciprocity gives the change in the joint's free speed.
  project(body: Body, linear: Vector3, angular: Vector3, sign: number) {
    if (!body.invMass || (body !== this.a && body !== this.b)) return 0
    const first = body === this.a
    const coupling =
      sign * body.invMass * linear.dot(this.axis) + angular.dot(first ? this.crossA : this.crossB)
    return first ? coupling : -coupling
  }
  record(load: { linear: Vector3; angular: Vector3 }, first: boolean) {
    const impulse = first ? this.accumulated : -this.accumulated
    load.linear.addScaledVector(this.axis, impulse)
    load.angular.addScaledVector(first ? this.crossA : this.crossB, impulse)
  }
  // Resume a row whose impulse is already present in the body velocities.
  seedApplied(impulse: number) {
    this.accumulated = impulse
  }
  total() {
    return this.accumulated
  }
  predict(target = 0) {
    return this.accumulated + (target - this.speed()) * this.mass
  }
  // Both tangent impulses use the same pre-friction velocity. Write each
  // component once, including when a contact releases its previous load.
  applyPair(next: number, second: ImpulseRow, other: number) {
    const x = next - this.accumulated,
      y = other - second.accumulated
    this.accumulated = next
    second.accumulated = other
    if (x === 0 && y === 0) return 0
    const { a, b } = this
    addPair(a.velocity, this.axis, x * a.invMass, second.axis, y * a.invMass)
    addPair(a.spin, this.spinA, x, second.spinA, y)
    if (b.invMass) {
      addPair(b.velocity, this.axis, -x * b.invMass, second.axis, -y * b.invMass)
      addPair(b.spin, this.spinB, -x, second.spinB, -y)
    }
    return Math.max(Math.abs(x), Math.abs(y))
  }
  apply(next: number) {
    const change = next - this.accumulated
    this.accumulated = next
    return this.accumulate(change)
  }
  // An increment smaller than one ulp of the accumulated impulse can
  // still give a light body a measurable speed correction.
  correct(change: number) {
    this.accumulated += change
    this.accumulate(change)
  }
  accumulate(change: number, a = this.a, b = this.b) {
    if (change === 0) return 0
    const { axis, spinA, spinB } = this
    a.velocity.addScaledVector(axis, change * a.invMass)
    b.velocity.addScaledVector(axis, -change * b.invMass)
    a.spin.addScaledVector(spinA, change)
    b.spin.addScaledVector(spinB, -change)
    return Math.abs(change)
  }
}
export function impulseRow(a: Body, b: Body, ra: Vector3, rb: Vector3, axis: Vector3) {
  return new ImpulseRow(a, b, ra, rb, axis)
}
export function angularRow(a: Body, b: Body, axis: Vector3) {
  const zero = new Vector3()
  return new ImpulseRow(a, b, zero, zero, zero, axis)
}
export function contactBasis(n: Vector3) {
  const tangent = new Vector3()
    .crossVectors(Math.abs(n.x) < 0.8 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0), n)
    .normalize()
  const bitangent = new Vector3().crossVectors(n, tangent)
  return { tangent, bitangent }
}
export function constraint(
  a: Body,
  b: Body,
  point: Vector3,
  n: Vector3,
  mu: number,
  law: Restitution,
  threshold: number,
  receipts?: Array<() => Vector3>,
) {
  const ra = a.radius ? n.clone().multiplyScalar(-a.radius) : point.clone().sub(a.position)
  const rb = b.radius ? n.clone().multiplyScalar(b.radius) : point.clone().sub(b.position)
  const row = (axis: Vector3) => impulseRow(a, b, ra, rb, axis)
  const normal = row(n)
  const approach = normal.speed()
  const restitution = atSpeed(law, -approach)
  const target = approach < -threshold ? -restitution * approach : 0
  const { tangent, bitangent } = contactBasis(n)
  const u = row(tangent),
    v = row(bitangent)
  // Projecting onto a circular Coulomb disk requires the same step in
  // both directions. Twice the inverse trace is invariant under rotation
  // of the tangent basis and minimizes the spectral radius for a 2x2 SPD block.
  const step = u.mass === v.mass ? u.mass : 2 / (1 / u.mass + 1 / v.mass)
  // Read the accumulated rows only after the final relaxation pass.
  receipts?.push(() =>
    n
      .clone()
      .multiplyScalar(normal.total())
      .addScaledVector(tangent, u.total())
      .addScaledVector(bitangent, v.total()),
  )
  // Accumulated impulses can decrease when another contact takes the load.
  const solve = (friction = true, omega = 1) => {
    const trial = normal.predict(target)
    const load = Math.max(0, omega === 1 ? trial : normal.total() + omega * (trial - normal.total()))
    const delta = normal.apply(load)
    if (!mu || !friction) return delta
    if (load === 0) return Math.max(delta, u.applyPair(0, v, 0))
    const x = u.total() - step * u.speed(),
      y = v.total() - step * v.speed()
    // The sum of absolute values bounds the tangent impulse length.
    // Keep a margin for rounding before bypassing the radial clamp.
    const budget = load * mu
    if (Math.abs(x) + Math.abs(y) < budget * (1 - 4 * Number.EPSILON))
      return Math.max(delta, u.applyPair(x, v, y))
    const length = Math.hypot(x, y)
    const scale = length > 0 ? Math.min(1, budget / length) : 0
    return Math.max(delta, u.applyPair(x * scale, v, y * scale))
  }
  solve.step = step
  solve.u = u
  solve.v = v
  solve.normal = normal
  solve.target = target
  solve.sustained = false
  solve.friction = mu
  return solve
}
