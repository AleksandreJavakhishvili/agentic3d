import { Matrix4, Vector3 } from 'three'
import { z } from 'zod'
import { expandedParts } from '../game/prefabs.js'
import { id } from '../id.js'
import { localPose } from '../pose.js'
import type { Frame, Scene } from '../types.js'
import type { PhysicsInput, Solver } from '../physics.js'
import { addLoad, type Loads } from './forces.js'
import { impulseRow, massProperties, torque } from './impulse.js'
import { xyz, type QueryWorld } from './query.js'
import { castRays, type RayQuery } from './rays.js'

const positive = z.number().positive().max(1e9)
const nonnegative = z.number().nonnegative().max(1e9)
export const vehicleSchema = z
  .strictObject({
    radius: positive.max(1e6).describe('Rolling radius in mm.'),
    restLength: positive.max(1e6).describe('Unloaded suspension length in mm.'),
    stiffness: positive.describe('Per-wheel spring rate in N/m.'),
    damping: nonnegative.describe('Per-wheel damping in N s/m.'),
    grip: nonnegative.default(1).describe('Multiplier on road friction.'),
    maxSteer: z.number().min(0).max(85).default(30).describe('Maximum steering angle in degrees.'),
    driveN: nonnegative.describe('Total drive force across powered wheels in N.'),
    brakeN: nonnegative.describe('Total braking force across all wheels in N.'),
    wheels: z
      .array(
        z.strictObject({
          mount: xyz.describe('Suspension mount in local mm relative to the chassis center.'),
          steer: z.boolean().optional(),
          driven: z.boolean().optional(),
          visual: id.optional(),
        }),
      )
      .min(1)
      .max(16),
  })
  .refine((v) => !v.driveN || v.wheels.some((w) => w.driven), 'Drive force requires a driven wheel')
const axis = z.number().min(-1).max(1)
const controls = z.strictObject({
  throttle: axis,
  steer: axis,
  brake: z.number().min(0).max(1).default(0),
})
export type VehicleInput = z.input<typeof controls>
type Input = z.output<typeof controls>
const idle: Input = { throttle: 0, steer: 0, brake: 0 }
const unloaded = () => ({
  ground: null as string | null,
  compressionMm: 0,
  steerDeg: 0,
  rollRad: 0,
  normalN: 0,
  driveN: 0,
  lateralN: 0,
})
export type WheelState = ReturnType<typeof unloaded>
type Bodies = NonNullable<Scene['physics']>['bodies']
export function wheelVisuals(bodies: Bodies) {
  const result = new Map<string, string>()
  for (const [name, body] of Object.entries(bodies))
    if (body.type === 'dynamic' && body.vehicle)
      for (const { visual } of body.vehicle.wheels) if (visual) result.set(visual, name)
  return result
}
export function vehicleBudget(bodies?: Bodies) {
  return Object.values(bodies ?? {}).reduce(
    (sum, b) => sum + (b.type === 'dynamic' ? (b.vehicle?.wheels.length ?? 0) : 0),
    0,
  )
}

export function vehicles(frame: Frame, { instances, dt, gravity }: PhysicsInput) {
  const cars = instances.flatMap(({ config, name, center }, index) => {
    if (config.type !== 'dynamic' || !config.vehicle) return []
    if (config.sensor) throw Error('Vehicle chassis must be solid: ' + name)
    const spec = config.vehicle
    const wheels = spec.wheels.map((w) => ({
      ...w,
      mount: new Vector3(...w.mount),
      reading: unloaded(),
    }))
    return [
      { name, index, center, spec, wheels, powered: wheels.filter((w) => w.driven).length, input: idle },
    ]
  })
  if (!cars.length) return
  const { parts, targets } = expandedParts(frame.scene)
  const visuals = new Set<string>()
  for (const car of cars)
    for (const { visual, mount } of car.wheels) {
      if (!visual) continue
      const part = parts[visual]
      const rest = mount.clone().add(car.center)
      rest.z -= car.spec.restLength
      if (
        !part ||
        part.parent !== car.name ||
        visuals.has(visual) ||
        instances.some((b) => b.name === visual) ||
        new Vector3(...part.position).distanceTo(rest) > 1e-5 ||
        frame.scene.animation?.tracks.some((t) => t.target.startsWith(targets(visual).part + '.'))
      )
        throw Error(
          'Wheel visual requires a unique untracked chassis child at the unloaded axle: ' + visual,
        )
      visuals.add(visual)
    }
  const props = instances.map((b) => massProperties(b.config, b.half))
  const g = new Vector3(...gravity)
  const commands = new Map<string, Input>()

  function step(solver: Solver, world: QueryWorld, external: Loads | undefined, last: boolean) {
    const bodies = instances.map((b, i) => {
      const motion = solver.motion(i)
      const body = { ...motion, ...props[i], inverse: motion.orientation.clone().invert() }
      if (body.invMass) {
        body.velocity.addScaledVector(g, dt)
        const load = external?.get(i)
        if (load) {
          body.velocity.addScaledVector(load.force, body.invMass * dt)
          body.spin.addScaledVector(torque(body, load.moment), dt)
        }
      }
      return body
    })
    const loads: Loads = new Map()
    for (const [i, load] of external ?? [])
      loads.set(i, { force: load.force.clone(), moment: load.moment.clone() })
    const contacts = []
    for (const car of cars) {
      const { index, name, wheels, spec, powered } = car
      const a = bodies[index]
      const input = (car.input = world.disabled.has(name) ? idle : (commands.get(name) ?? idle))
      const up = new Vector3(0, 0, 1).applyQuaternion(a.orientation)
      const rays: RayQuery[] = wheels.map((w) => ({
        from: name,
        origin: w.mount.clone().applyQuaternion(a.orientation).toArray(),
        direction: up.clone().negate().toArray(),
        maxDistance: spec.restLength + spec.radius,
      }))
      const hits = castRays(rays, world)
      for (const [i, wheel] of wheels.entries()) {
        const hit = hits[i]
        const state = (wheel.reading = {
          ...unloaded(),
          rollRad: wheel.reading.rollRad,
          steerDeg: wheel.steer ? input.steer * spec.maxSteer : 0,
        })
        if (!hit) continue
        const normal = new Vector3(...hit.normal)
        const cosine = normal.dot(up)
        if (cosine <= 1e-4) continue
        const j = world.index(hit.body),
          b = bodies[j]
        const point = new Vector3(...hit.point)
        const ra = point.clone().sub(a.position),
          rb = point.clone().sub(b.position)
        const angle = (state.steerDeg * Math.PI) / 180
        const forward = new Vector3(Math.sin(angle), Math.cos(angle), 0)
          .applyQuaternion(a.orientation)
          .projectOnPlane(normal)
          .normalize()
        const right = forward.clone().cross(normal)
        const suspension = impulseRow(a, b, ra, rb, normal)
        const rolling = impulseRow(a, b, ra, rb, forward)
        const sideways = impulseRow(a, b, ra, rb, right)
        state.ground = hit.body
        state.compressionMm = Math.min(spec.restLength, spec.restLength + spec.radius - hit.distance)
        const gain = (dt * (spec.damping + dt * spec.stiffness)) / cosine
        const bias = dt * spec.stiffness * state.compressionMm
        const grip = spec.grip * instances[j].config.friction
        const drive = wheel.driven ? (input.throttle * spec.driveN * 1000 * dt) / powered : 0
        const brake = (input.brake * spec.brakeN * 1000 * dt) / wheels.length
        contacts.push({
          solve() {
            // Implicit spring and damper. Account for the speed change caused
            // by this row and all other wheels before committing any impulses.
            const old = suspension.total()
            const next = old + (bias - gain * suspension.speed() - old) / (1 + gain / suspension.mass)
            suspension.apply(Math.max(0, next))
            const limit = grip * suspension.total()
            const longitudinal = brake ? Math.max(-brake, Math.min(brake, rolling.predict())) : drive
            const lateral = sideways.predict()
            const magnitude = Math.hypot(longitudinal, lateral)
            const scale = magnitude > limit ? limit / magnitude : 1
            rolling.applyPair(longitudinal * scale, sideways, lateral * scale)
          },
          commit() {
            const push = normal
              .clone()
              .multiplyScalar(suspension.total())
              .addScaledVector(forward, rolling.total())
              .addScaledVector(right, sideways.total())
            if (push.lengthSq()) {
              // Spread the impulse across the substep, like gravity. A kick
              // at the start would bias the static suspension height.
              const force = push.divideScalar(dt)
              addLoad(loads, index, force, ra)
              if (b.invMass) addLoad(loads, j, force.negate(), rb)
            }
            state.normalN = suspension.total() / (1000 * dt)
            state.driveN = rolling.total() / (1000 * dt)
            state.lateralN = sideways.total() / (1000 * dt)
            state.rollRad -= (rolling.speed() * dt) / spec.radius
          },
        })
      }
    }
    for (let pass = 0; pass < 16; pass++) for (const contact of contacts) contact.solve()
    for (const contact of contacts) contact.commit()
    if (last) commands.clear()
    return loads
  }
  return {
    step,
    drive(name: string, input: VehicleInput) {
      if (!cars.some((car) => car.name === name)) throw Error('Expected vehicle ' + name)
      commands.set(name, controls.parse(input))
    },
    reset(name: string) {
      commands.delete(name)
      const car = cars.find((c) => c.name === name)
      if (!car) return
      car.input = idle
      for (const wheel of car.wheels) wheel.reading = unloaded()
    },
    snapshot() {
      return Object.fromEntries(
        cars.map(({ name, wheels, input }) => [
          name,
          { ...input, wheels: wheels.map((w) => ({ ...w.reading })) },
        ]),
      )
    },
    place(poses: Record<string, number[]>) {
      for (const { name, wheels } of cars) {
        const matrix = new Matrix4().fromArray(poses[name])
        const base = new Matrix4().extractRotation(matrix).copyPosition(matrix)
        for (const { visual, reading } of wheels)
          if (visual) {
            const part = parts[visual]
            const pose = base
              .clone()
              .multiply(new Matrix4().makeTranslation(...part.position))
              .multiply(new Matrix4().makeTranslation(0, 0, reading.compressionMm))
              .multiply(new Matrix4().makeRotationZ((-reading.steerDeg * Math.PI) / 180))
              .multiply(new Matrix4().makeRotationX(reading.rollRad))
              .multiply(localPose({ ...part, position: [0, 0, 0] }))
              .scale(new Vector3(...part.dimensions))
            poses[visual] = pose.toArray()
          }
      }
    },
  }
}
