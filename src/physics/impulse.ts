import { variableBatch } from './rigid-runtime.js'
import { packInertia } from './motion.js'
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
// Keep the axis, two moments and two inverse-inertia products packed.
// Each row references one immutable range until the solve and audit finish.
class ImpulseRow {
  private accumulated = 0
  constructor(
    readonly a: Body,
    readonly b: Body,
    private readonly data: Float64Array,
    private readonly at: number,
  ) {}
  get mass() {
    return this.data[this.at + 15]
  }
  private dot(v: Vector3, offset: number) {
    const i = this.at + offset,
      p = this.data
    return v.x * p[i] + v.y * p[i + 1] + v.z * p[i + 2]
  }
  private add(v: Vector3, offset: number, k: number) {
    const i = this.at + offset,
      p = this.data
    v.x += p[i] * k
    v.y += p[i + 1] * k
    v.z += p[i + 2] * k
  }
  addReceipt(v: Vector3) {
    this.add(v, 0, this.accumulated)
  }
  // Raw Jacobian and inverse inertia products for the Rust block solver.
  packAxis(packet: Float64Array, at: number, ids: Map<Body, number>) {
    const id = (body: Body) => {
      let index = ids.get(body)
      if (index === undefined && !body.invMass) return 0
      if (index === undefined) ids.set(body, (index = ids.size + 1))
      return index
    }
    this.packIndexedAxis(packet, at, id(this.a), id(this.b))
  }
  packIndexedAxis(packet: Float64Array, at: number, a: number, b: number) {
    packet[at] = a
    packet[at + 1] = b
    packet[at + 2] = this.a.invMass
    packet[at + 3] = this.b.invMass
    for (let k = 0; k < 15; k++) packet[at + 4 + k] = this.data[this.at + k]
  }
  speed(a = this.a, b = this.b) {
    return this.dot(a.velocity, 0) - this.dot(b.velocity, 0) + this.dot(a.spin, 3) - this.dot(b.spin, 6)
  }
  record(load: { linear: Vector3; angular: Vector3 }, first: boolean) {
    const impulse = first ? this.accumulated : -this.accumulated
    this.add(load.linear, 0, impulse)
    this.add(load.angular, first ? 3 : 6, impulse)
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
    this.accumulate(x)
    second.accumulate(y)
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
    this.add(a.velocity, 0, change * a.invMass)
    this.add(b.velocity, 0, -change * b.invMass)
    this.add(a.spin, 9, change)
    this.add(b.spin, 12, -change)
    return Math.abs(change)
  }
}
const bodyWords = 37,
  header = 4 + 2 * bodyWords,
  axisWords = 16,
  frameWords = 3 * axisWords + 2
let frames: ReturnType<typeof variableBatch> | undefined
function endpoint(body: Body, center: Vector3, p: Float64Array, at: number) {
  packInertia(body, p, at)
  p[at + 22] = body.invMass
  body.orientation.toArray(p, at + 23)
  center.toArray(p, at + 27)
  p[at + 30] = body.radius
  body.velocity.toArray(p, at + 31)
  body.spin.toArray(p, at + 34)
}

function writeFrame(
  p: Float64Array,
  at: number,
  a: Body,
  b: Body,
  n: Vector3,
  points: Vector3[],
  ra?: Vector3,
  rb?: Vector3,
) {
  p[at] = Number(!!ra)
  n.toArray(p, at + 1)
  endpoint(a, ra ?? a.position, p, at + 4)
  endpoint(b, rb ?? b.position, p, at + 4 + bodyWords)
  for (let i = 0; i < points.length; i++) points[i].toArray(p, at + header + 3 * i)
}

// Copy all three rows before reusing the scratch packet. An explicit pair
// of lever arms requests just one axis for displacement or spring solves.
function prepare(a: Body, b: Body, n: Vector3, points: Vector3[], ra?: Vector3, rb?: Vector3) {
  const batch = (frames ??= variableBatch('contact_frame_v1'))
  const p = batch.resize(header + (ra ? axisWords : (3 + frameWords) * points.length))
  writeFrame(p, 0, a, b, n, points, ra, rb)
  if (batch.run() !== 0) throw Error('Invalid rigid contact frame')
  return batch.packet
}
export function impulseRow(a: Body, b: Body, ra: Vector3, rb: Vector3, axis: Vector3) {
  return new ImpulseRow(a, b, prepare(a, b, axis, [], ra, rb).slice(header), 0)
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
  law: Restitution | null,
  threshold: number,
  receipts?: Array<() => Vector3>,
) {
  return contactRows(a, b, [point], n, mu, law, threshold, receipts)[0]
}

type ColliderMotion = { orientation: Quaternion; travel: Vector3; acceleration: Vector3 }
type ContactTiming = {
  left: ColliderMotion
  right: ColliderMotion
  lawA: number
  lawB: number
  h: number
  threshold: number
  overlap: number
  sustained: boolean
  rolling: 0 | 1 | 2
}

// A world resets this storage only after all receipt callbacks have run.
// On growth earlier rows keep their own buffer until the pass ends.
export function contactStorage(materials: readonly number[] = [], module?: WebAssembly.Module) {
  const policy = 27,
    frame = policy + materials.length
  let kernel: ReturnType<typeof variableBatch> | undefined,
    capacity = 0
  let data = new Float64Array(0),
    used = 0
  return {
    reset() {
      used = 0
    },
    // Curve codes and travel belong to colliders. Axes and angular speeds
    // belong to the two carriers, which may own several colliders each.
    classify(
      a: Body,
      b: Body,
      points: Vector3[],
      n: Vector3,
      mu: number,
      receipts: Array<() => Vector3> | undefined,
      timing: ContactTiming,
    ) {
      if (!points.length) return { rows: [], plane: 0, steady: false }
      if (!kernel || points.length > capacity) {
        capacity = Math.max(4, points.length, capacity * 2)
        kernel ??= variableBatch('contact_frame_v2', module)
        kernel.resize(frame + header + capacity * (3 + frameWords + 2))
        kernel.packet[0] = materials.length
        kernel.packet.set(materials, policy)
      }
      const p = kernel.packet
      p[1] = points.length
      p[2] = timing.lawA
      p[3] = timing.lawB
      p[4] = timing.h
      p[5] = timing.threshold
      p[6] = timing.overlap
      p[7] = Number(timing.sustained)
      timing.left.travel.toArray(p, 8)
      timing.right.travel.toArray(p, 11)
      timing.left.acceleration.toArray(p, 14)
      timing.right.acceleration.toArray(p, 17)
      p[20] = timing.rolling
      timing.right.orientation.toArray(p, 21)
      writeFrame(p, frame, a, b, n, points)
      if (kernel.run() !== 0) throw Error('Invalid rigid contact response')
      const packet = kernel.packet
      const start = frame + header + 3 * points.length
      const size = points.length * frameWords
      const rows = readRows(
        a,
        b,
        points,
        mu,
        null,
        timing.threshold,
        receipts,
        this.save(packet, start, size),
        packet,
        start + size,
      )
      return { rows, plane: packet[25], steady: !!packet[26] }
    },
    save(packet: Float64Array, start: number, size = packet.length - start) {
      if (used + size > data.length) {
        data = new Float64Array(Math.max(4 * frameWords, 2 * data.length, size))
        used = 0
      }
      const at = used
      for (let i = start; i < start + size; i++) data[used++] = packet[i]
      return { data, at }
    },
  }
}

export function contactRows(
  a: Body,
  b: Body,
  points: Vector3[],
  n: Vector3,
  mu: number,
  law: Restitution | null,
  threshold: number,
  receipts?: Array<() => Vector3>,
  storage?: ReturnType<typeof contactStorage>,
) {
  if (!points.length) return []
  const packet = prepare(a, b, n, points)
  const start = header + 3 * points.length
  const saved = storage ? storage.save(packet, start) : { data: packet.slice(start), at: 0 }
  return readRows(a, b, points, mu, law, threshold, receipts, saved)
}

function readRows(
  a: Body,
  b: Body,
  points: Vector3[],
  mu: number,
  law: Restitution | null,
  threshold: number,
  receipts: Array<() => Vector3> | undefined,
  { data: p, at: base }: { data: Float64Array; at: number },
  results?: Float64Array,
  offset = 0,
) {
  return points.map((_, i) => {
    const at = base + i * frameWords
    const normal = new ImpulseRow(a, b, p, at)
    const u = new ImpulseRow(a, b, p, at + axisWords)
    const v = new ImpulseRow(a, b, p, at + 2 * axisWords)
    const step = p[at + 48],
      approach = p[at + 49]
    const target = results
      ? results[offset + 2 * i]
      : law !== null && approach < -threshold
        ? -atSpeed(law, -approach) * approach
        : 0
    receipts?.push(() => {
      const impulse = new Vector3()
      normal.addReceipt(impulse)
      u.addReceipt(impulse)
      v.addReceipt(impulse)
      return impulse
    })
    // Accumulated impulses can decrease when another contact takes the load.
    const solve = (friction = true, omega = 1) => {
      const trial = normal.predict(solve.target)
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
    solve.approach = approach
    solve.target = target
    solve.sustained = !!results?.[offset + 2 * i + 1]
    solve.friction = mu
    return solve
  })
}
