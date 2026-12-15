import { Matrix4, Vector3 } from 'three'
import { z } from 'zod'
import { expandedParts } from '../game/prefabs.js'
import { id } from '../id.js'
import { localPose } from '../pose.js'
import type { Frame, Scene } from '../types.js'
import type { PhysicsInput, Solver } from '../physics.js'
import type { Loads } from './forces.js'
import { bodyProperties } from './impulse.js'
import { xyz, type QueryWorld } from './query.js'
import { packInertia } from './motion.js'
import { fixedBatch, motionLayout } from './rigid-runtime.js'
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
  const props = instances.map(bodyProperties)
  const commands = new Map<string, Input>()

  // One reusable packet for all cars. At most two distinct endpoints per wheel.
  const header = 6,
    stride = 84,
    bodyStride = motionLayout.properties + 14
  const capacity = cars.reduce((n, car) => n + car.wheels.length, 0)
  const batch = fixedBatch('vehicle_v3', header + (stride + 2 * (bodyStride + 6)) * capacity)
  batch.packet.set([dt, ...gravity], 2)
  const ids = new Map<number, number>()
  const motions = new Map<number, ReturnType<Solver['motion']>>()
  function id(index: number) {
    let slot = ids.get(index)
    if (slot === undefined) ids.set(index, (slot = ids.size + 1))
    return slot
  }
  function step(solver: Solver, world: QueryWorld, external: Loads | undefined, last: boolean) {
    const packet = batch.packet
    ids.clear()
    motions.clear()
    const loads: Loads = new Map()
    for (const [i, load] of external ?? [])
      loads.set(i, { force: load.force.clone(), moment: load.moment.clone() })
    const contacts = []
    for (const car of cars) {
      const { index, name, wheels, spec, powered } = car
      const a = solver.motion(index)
      motions.set(index, a)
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
        const j = world.index(hit.body)
        const at: number = header + stride * contacts.length
        packet[at] = id(index)
        packet[at + 1] = id(j)
        packet.set(hit.normal, at + 2)
        packet.set(hit.point, at + 5)
        packet[at + 8] = state.steerDeg
        packet[at + 69] = state.rollRad
        packet.set(
          [
            spec.restLength,
            spec.radius,
            hit.distance,
            spec.damping,
            spec.stiffness,
            spec.grip,
            instances[j].config.friction,
            input.throttle,
            spec.driveN,
            wheel.driven ? powered : 0,
            input.brake,
            spec.brakeN,
            wheels.length,
          ],
          at + 71,
        )
        contacts.push({ at, state, ground: hit.body })
      }
    }
    if (contacts.length) {
      packet[0] = contacts.length
      packet[1] = ids.size
      const velocities = header + stride * contacts.length
      const bodies = velocities + 6 * ids.size
      for (const [index, slot] of ids) {
        const motion = motions.get(index) ?? solver.motion(index)
        const v = velocities + 6 * (slot - 1)
        motion.velocity.toArray(packet, v)
        motion.spin.toArray(packet, v + 3)
        const at = bodies + bodyStride * (slot - 1)
        packet.fill(0, at, at + bodyStride)
        packInertia(props[index], packet, at)
        packet[at + 22] = props[index].invMass
        motion.position.toArray(packet, at + 23)
        motion.orientation.toArray(packet, at + 26)
        const load = loads.get(index)
        load?.force.toArray(packet, at + 30)
        load?.moment.toArray(packet, at + 33)
      }
      if (batch.run() !== contacts.length) throw Error('Invalid wheel solver packet')
      for (const [index, slot] of ids) {
        if (!props[index].invMass) continue
        const at = bodies + bodyStride * (slot - 1) + 30
        const load = loads.get(index) ?? { force: new Vector3(), moment: new Vector3() }
        load.force.fromArray(packet, at)
        load.moment.fromArray(packet, at + 3)
        if (load.force.lengthSq() || load.moment.lengthSq()) loads.set(index, load)
      }
      for (const { at, state, ground } of contacts) {
        if (packet[at + 70] < 0) continue
        state.ground = ground
        state.normalN = packet[at + 66]
        state.driveN = packet[at + 67]
        state.lateralN = packet[at + 68]
        state.rollRad = packet[at + 69]
        state.compressionMm = packet[at + 70]
      }
    }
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
