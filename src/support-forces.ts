import { Vector3 } from 'three'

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

type Pose = { seconds: number; points: Vector3[] }

// Each point can accelerate independently. Combining the positions first
// would discard the couple from opposite forces applied at different heights.
export function inertialReaction(
  before: Pose,
  current: Pose,
  after: Pose,
  masses: { kg: number }[],
  planeZ: number,
  { gravityMmS2, staticFriction }: { gravityMmS2: number[]; staticFriction?: number },
) {
  const left = current.seconds - before.seconds,
    right = after.seconds - current.seconds
  if (!(left > 0 && right > 0)) throw Error('Invalid sample spacing')
  const origin = new Vector3(current.points[0].x, current.points[0].y, planeZ)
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
  }
  const demand = frictionDemand(force.z, Math.hypot(force.x, force.y), staticFriction)
  if (!moment.toArray().every(Number.isFinite)) throw Error('Invalid reaction moment')
  if (force.z <= 0) return { loadXY: null, reaction: { ...demand, yawMomentNmm: null } }
  // At the pressure center the resultant has no residual X or Y moment.
  const dx = -moment.y / force.z,
    dy = moment.x / force.z
  const loadXY: [number, number] = [origin.x + dx, origin.y + dy]
  const yawMomentNmm = moment.z - dx * force.y + dy * force.x
  if (![...loadXY, yawMomentNmm].every(Number.isFinite)) throw Error('Invalid inertial projection')
  return { loadXY, reaction: { ...demand, yawMomentNmm } }
}
