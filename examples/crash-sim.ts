import { hood, hoodPanel } from './hood.js'
import { crushBody, type ImpactContact } from '../src/physics/crush.js'
import R from '@dimforge/rapier3d-compat'
export const dt = 1 / 120
export const lanes = [-8, 0, 8]
export type Axle = { x: number; y: number; radius: number; steer: boolean }
type Face = 'front' | 'rear' | 'left' | 'right'
const longitudinal = {
  yieldNewtons: 140000,
  hardeningNPerM: 850000,
  limitM: 0.89,
  radiusM: 1.62,
  fraction: 0.48,
}
const side = { ...longitudinal, limitM: 0.27, radiusM: 1.1 }
const xyz = ({ x, y, z }: R.Vector): [number, number, number] => [x, y, z]
const quat = (q: R.Rotation): [number, number, number, number] => [q.x, q.y, q.z, q.w]
export function range(wheels: Axle[], lane: number, rest = new Float32Array(0)) {
  const world = new R.World({ x: 0, y: 0, z: -9.81 })
  world.timestep = dt
  world.maxCcdSubsteps = 4
  world.numSolverIterations = 10
  const targets: { collider: R.Collider; size: number[]; kind: string }[] = []
  function box(x: number, y: number, z: number, w: number, l: number, h: number, kind = '', kg = 0) {
    const body = world.createRigidBody(
      (kg ? R.RigidBodyDesc.dynamic() : R.RigidBodyDesc.fixed())
        .setTranslation(x, y, z)
        .setCcdEnabled(kg > 0),
    )
    const shape = R.ColliderDesc.cuboid(w / 2, l / 2, h / 2)
      .setFriction(0.6)
      .setRestitution(0.08)
    if (kg) shape.setMass(kg)
    const collider = world.createCollider(shape, body)
    if (kind) targets.push({ collider, size: [w, l, h], kind })
    return collider
  }
  const floor = box(0, 45, -0.25, 32, 136, 0.5)
  for (const x of [-13.2, 13.2]) box(x, 45, 0.55, 0.4, 140, 1.1)
  for (const y of [-13, 111]) box(0, y, 1, 26, 1, 2, 'wall')
  box(-8, 72, 0.94, 5, 1.4, 1.88, 'wall')
  for (let i = -3; i <= 3; i++)
    for (let k = 0; k < 5; k++) box(i * 0.81, 72, 0.25 + k * 0.502, 0.8, 0.76, 0.5, 'brick', 75)
  box(8.47, 72, 1.4, 0.55, 0.55, 2.8, 'post')
  const car = world.createRigidBody(
    R.RigidBodyDesc.dynamic()
      .setTranslation(lanes[lane], 0, 0.63)
      .setCcdEnabled(true)
      .setLinearDamping(0.03)
      .setAngularDamping(0.45),
  )
  const nose = world.createCollider(
    R.ColliderDesc.cuboid(0.92, 2.22, 0.32).setMass(1380).setFriction(0.48).setRestitution(0.1),
    car,
  )
  world.createCollider(
    R.ColliderDesc.cuboid(0.64, 0.85, 0.16).setTranslation(0, -0.38, 0.48).setMass(40),
    car,
  )
  const motor = world.createVehicleController(car)
  motor.indexUpAxis = 2
  motor.setIndexForwardAxis = 1
  wheels.forEach(({ x, y, radius }, i) => {
    motor.addWheel({ x, y, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 1, y: 0, z: 0 }, 0.32, radius)
    motor.setWheelSuspensionStiffness(i, 55)
    motor.setWheelSuspensionCompression(i, 4)
    motor.setWheelSuspensionRelaxation(i, 5)
    motor.setWheelMaxSuspensionTravel(i, 0.16)
    motor.setWheelFrictionSlip(i, 2)
  })
  const panel = hoodPanel()
  const combined = new Float32Array(rest.length + 3 * hood.nodes.length)
  combined.set(rest)
  hood.nodes.forEach((node, i) => combined.set(node.position, rest.length + 3 * i))
  const shell = crushBody(combined, {
    front: { ...longitudinal, inward: [0, -1, 0] },
    rear: { ...longitudinal, inward: [0, 1, 0], limitM: 0.65 },
    left: { ...side, inward: [1, 0, 0] },
    right: { ...side, inward: [-1, 0, 0] },
  })
  let center = { x: 0, y: 0, z: 0 }
  const depths = { front: 0, rear: 0, left: 0, right: 0 }
  const moving = new Map(
    targets
      .filter((t) => t.collider.parent()!.isDynamic())
      .map(({ collider }) => {
        const body = collider.parent()!
        return [collider.handle, { body, v: body.linvel(), w: body.angvel(), q: body.rotation() }]
      }),
  )
  function velocity(body: R.RigidBody) {
    return { velocity: xyz(body.linvel()), angularVelocity: xyz(body.angvel()) }
  }
  let steering = 0
  function step(gas: number, turn: number, brake: boolean) {
    steering += (turn * 0.28 - steering) * 0.09
    wheels.forEach((w, i) => {
      motor.setWheelSteering(i, w.steer ? steering : 0)
      motor.setWheelEngineForce(i, brake ? 0 : gas * 3200)
      motor.setWheelBrake(i, brake ? 100 : 0)
    })
    motor.updateVehicle(dt, undefined, undefined, (c) => c.parent()?.handle !== car.handle)
    const before = car.linvel(),
      spin = car.angvel(),
      rotation = car.rotation()
    for (const { body, v, w, q } of moving.values()) {
      body.linvel(v)
      body.angvel(w)
      body.rotation(q)
    }
    world.step()
    const contacts: ImpactContact<Face>[] = []
    let total = 0
    let post = false
    world.contactPairsWith(nose, (other) => {
      if (other.handle === floor.handle) return
      const target = targets.find((t) => t.collider.handle === other.handle)
      world.contactPair(nose, other, (m, flip) => {
        const n = flip ? m.localNormal2() : m.localNormal1()
        const component = Math.max(Math.abs(n.x), Math.abs(n.y))
        if (component <= Math.abs(n.z)) return
        const face: Face =
          component === Math.abs(n.y) ? (n.y > 0 ? 'front' : 'rear') : n.x > 0 ? 'right' : 'left'
        for (let i = 0; i < m.numContacts(); i++) {
          const pt = flip ? m.localContactPoint2(i) : m.localContactPoint1(i)
          const j = m.contactImpulse(i) * component
          if (!pt || j <= 0) continue
          const hit: ImpactContact<Face> = {
            region: face,
            impulseNs: j,
            contact: [pt.x + center.x, pt.y + center.y, pt.z],
          }
          const block = moving.get(other.handle)
          if (block) {
            const otherPt = flip ? m.localContactPoint1(i) : m.localContactPoint2(i)
            if (!otherPt) continue
            // Each movable block has a single centered collider.
            hit.target = {
              localArm: xyz(otherPt),
              rotation: quat(block.q),
              before: { velocity: xyz(block.v), angularVelocity: xyz(block.w) },
              after: velocity(block.body),
            }
          }
          contacts.push(hit)
          total += j
          if (target?.kind === 'post') {
            post = true
            hit.radiusM = 1.15
          }
        }
      })
    })
    let strongest: Face | undefined,
      impulse = 0
    const threshold = 650
    const damage =
      total > threshold
        ? shell.impactContacts(
            {
              massKg: car.mass(),
              localCenter: xyz(car.localCom()),
              principalMoments: xyz(car.principalInertia()),
              principalFrame: quat(car.principalInertiaLocalFrame()),
              rotation: quat(rotation),
              velocity: xyz(before),
              angularVelocity: xyz(spin),
            },
            velocity(car),
            contacts,
            threshold,
          )
        : undefined
    if (damage)
      for (const face of Object.keys(depths) as Face[]) {
        const j = damage.regions[face].impulseNs
        if (j > impulse) {
          strongest = face
          impulse = j
        }
      }
    if (damage && damage.work > 0) {
      for (const face of Object.keys(depths) as Face[]) depths[face] = damage.regions[face].depth
      const { left, right, front, rear } = depths
      center = { x: (left - right) / 2, y: (rear - front) / 2, z: 0 }
      nose.setHalfExtents({ x: 0.92 - (left + right) / 2, y: 2.22 - (front + rear) / 2, z: 0.32 })
      nose.setTranslationWrtParent(center)
      nose.setMass(1380)
    }
    const brokenLinks = panel.step(dt, damage?.work ? damage.positions.slice(rest.length) : undefined)
    if (damage) damage.positions = damage.positions.subarray(0, rest.length)
    const [x, y] = strongest && damage ? damage.regions[strongest].contact : [0, 0]
    return { brokenLinks, impulse, post, x, y, speed: Math.hypot(before.x, before.y), strongest, damage }
  }
  return { world, motor, car, nose, targets, step, depths, panel }
}
