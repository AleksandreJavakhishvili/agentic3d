import type { LoadCommand } from './push.js'
import { z } from 'zod'
import { crossingFields, crossesThreshold, type JointReadings } from './joint-crossing.js'
import { Matrix4, Quaternion, Vector3 } from 'three'
import type { Frame, Scene } from '../types.js'

export const freeSliderSchema = z
  .strictObject({
    loads: z
      .literal('scheduled')
      .optional()
      .describe(
        'Include axial gravity and scheduled or game-rule forces and impulses. Defaults to unloaded.',
      ),
    joint: crossingFields.joint,
    at: crossingFields.at,
    direction: crossingFields.direction,
  })
  .describe(
    'Compare a velocity slider to an unbounded reference following the replay commands. Mark in mm. Contacts, drag, controllers and stops are excluded.',
  )

type State = { travelMm: number; speedMmS: number }
type Peak = { tick: number; expected: number; actual: number; absoluteError: number }

// Integrate from the start of each constant command and load. The motor
// saturates outside [target - cap/damping, target + cap/damping].
function response(
  start: State,
  seconds: number,
  target: number,
  damping: number,
  cap: number,
  load: number,
) {
  let { travelMm, speedMmS } = start
  function coast(t: number, a: number) {
    travelMm += t * (speedMmS + 0.5 * a * t)
    speedMmS += a * t
    seconds -= t
  }
  const error = target - speedMmS
  const excess = Math.abs(error) - cap / damping
  if (excess >= 0) {
    const sign = Math.sign(error)
    const acceleration = load + sign * cap
    // A load opposing the saturated motor can prevent re-entry forever.
    coast(
      sign * acceleration > 0 ? Math.min(seconds, excess / (sign * acceleration)) : seconds,
      acceleration,
    )
    if (!seconds) return { travelMm, speedMmS }
  }
  // If the equilibrium lies beyond the motor's authority, find the
  // time to the opposite speed boundary before continuing at the cap.
  let t = seconds
  if (Math.abs(load) > cap) {
    const distance = cap - Math.sign(load) * damping * (speedMmS - target)
    t = Math.min(t, Math.log1p(Math.max(0, distance) / (Math.abs(load) - cap)) / damping)
  }
  const z = damping * t
  const gain = -Math.expm1(-z)
  const acceleration = load + damping * (target - speedMmS)
  const integral = z < 1e-4 ? 0.5 - z / 6 + (z * z) / 24 : (1 - gain / z) / z
  travelMm += t * (speedMmS + acceleration * t * integral)
  speedMmS += acceleration * (z ? gain / damping : t)
  seconds -= t
  if (seconds > 0) coast(seconds, load - Math.sign(load) * cap)
  return { travelMm, speedMmS }
}

type Physics = NonNullable<Scene['physics']>
type Impulse = NonNullable<Physics['impulses']>[number]
type Force = NonNullable<Physics['forces']>[number]
function loadSchedule(
  physics: Physics,
  model: Frame['model'],
  joint: Extract<NonNullable<Physics['joints']>[string], { type: 'slider' }>,
  mass: number,
) {
  function rotation(name: string) {
    const q = new Quaternion()
    new Matrix4().fromArray(model.objects[name].matrix).decompose(new Vector3(), q, new Vector3())
    return q.normalize()
  }
  const axis = new Vector3(...joint.axis).normalize().applyQuaternion(rotation(joint.a))
  const localAxis = axis.clone().applyQuaternion(rotation(joint.b).invert())
  const gravity = axis.dot(new Vector3(...physics.gravity))
  type Interval = { value: number; end: number }
  const starts = new Map<number, Interval[]>()
  const active = new Set<Interval>()
  const kicks = new Map<number, number>()
  function force(f: Force) {
    if (f.target !== joint.b) return
    const direction = f.space === 'local' ? localAxis : axis
    const value = (direction.dot(new Vector3(...f.newtons)) * 1000) / mass
    const list = starts.get(f.start) ?? []
    list.push({ value, end: f.end })
    starts.set(f.start, list)
  }
  function impulse(f: Impulse) {
    if (f.target !== joint.b) return
    const delta = axis.dot(new Vector3(...f.vector)) / mass
    kicks.set(f.step, (kicks.get(f.step) ?? 0) + delta)
  }
  physics.forces?.forEach(force)
  physics.impulses?.forEach(impulse)
  return {
    input(start: number, command: LoadCommand) {
      if (command.type === 'force') force({ ...command, start, end: start + command.ticks - 1 })
      else impulse({ ...command, step: start })
    },
    at(tick: number) {
      for (const item of starts.get(tick) ?? []) active.add(item)
      starts.delete(tick)
      let acceleration = gravity
      for (const item of active) {
        acceleration += item.value
        if (item.end === tick) active.delete(item)
      }
      const kick = kicks.get(tick) ?? 0
      kicks.delete(tick)
      return { acceleration, kick }
    },
  }
}

export function freeSlider(
  physics: Scene['physics'],
  watch: z.output<typeof freeSliderSchema>,
  model?: Frame['model'],
) {
  const { joint, at, direction } = watch
  const config = physics?.joints?.[joint]
  if (!physics || config?.type !== 'slider' || !config.motor || !('velocity' in config.motor))
    throw Error('Expected velocity slider ' + joint)
  const body = physics.bodies[config.b]
  if (physics.bodies[config.a]?.type !== 'fixed' || body?.type !== 'dynamic')
    throw Error('Slider reference requires a fixed A and dynamic B')
  if (watch.loads && !model) throw Error('Scheduled slider loads require evaluated transforms')
  const schedule = watch.loads ? loadSchedule(physics, model!, config, body.mass) : undefined
  let load = 0,
    loadChanges = 0,
    impulseTicks = 0
  const cap = config.motor.maxEffort / body.mass
  if (!Number.isFinite(cap) || cap <= 0) throw Error('Invalid slider acceleration limit')
  const { damping } = config.motor
  let target = config.motor.velocity
  let origin: State | undefined, previous: State | undefined
  let measured: State | undefined
  let firstCrossingMismatch: null | {
    tick: number
    expected: { beforeMm: number; afterMm: number }
    actual: { beforeMm: number; afterMm: number }
  } = null
  let segmentTick = 0,
    samples = 0,
    changes = 0
  let expectedTick: number | null = null,
    actualTick: number | null = null
  let peakTravelMm: Peak | null = null,
    peakSpeedMmS: Peak | null = null
  function peak(old: Peak | null, tick: number, expected: number, actual: number) {
    const absoluteError = Math.abs(expected - actual)
    if (!Number.isFinite(absoluteError)) throw Error('Invalid slider reading at tick ' + tick)
    return old && old.absoluteError >= absoluteError ? old : { tick, expected, actual, absoluteError }
  }
  return {
    onLoadCommand: schedule ? (command: LoadCommand) => schedule.input(samples + 1, command) : undefined,
    onMotorTarget(name: string, value: number) {
      if (name !== joint || value === target) return
      target = value
      changes++
      origin = previous
      segmentTick = samples
    },
    onJointMotion(tick: number, before: JointReadings, after: JointReadings) {
      const a = before[joint],
        b = after[joint]
      if (!a.active || !b.active)
        throw Error('Slider reference requires an active joint at tick ' + tick)
      origin ??= { travelMm: a.travelMm!, speedMmS: a.speedMmS! }
      if (schedule) {
        const { acceleration, kick } = schedule.at(tick)
        if (load !== acceleration || kick !== 0) {
          if (load !== acceleration) loadChanges++
          if (kick !== 0) impulseTicks++
          const start = previous ?? origin
          origin = { travelMm: start.travelMm, speedMmS: start.speedMmS + kick }
          segmentTick = tick - 1
          load = acceleration
        }
      }
      const expected = response(origin, (tick - segmentTick) * physics.dt, target, damping, cap, load)
      const prior = previous?.travelMm ?? origin.travelMm
      const idealCrossing = crossesThreshold(direction, prior, expected.travelMm, at)
      const actualCrossing = crossesThreshold(direction, a.travelMm!, b.travelMm!, at)
      if (idealCrossing) expectedTick ??= tick
      if (actualCrossing) actualTick ??= tick
      if (idealCrossing !== actualCrossing)
        firstCrossingMismatch ??= {
          tick,
          expected: { beforeMm: prior, afterMm: expected.travelMm },
          actual: { beforeMm: a.travelMm!, afterMm: b.travelMm! },
        }
      measured = { travelMm: b.travelMm!, speedMmS: b.speedMmS! }
      peakTravelMm = peak(peakTravelMm, tick, expected.travelMm, b.travelMm!)
      peakSpeedMmS = peak(peakSpeedMmS, tick, expected.speedMmS, b.speedMmS!)
      previous = expected
      samples = tick
    },
    report() {
      return {
        ...watch,
        ...(schedule && { loadChanges, impulseTicks }),
        samples,
        changes,
        expectedTick,
        actualTick,
        firstCrossingMismatch,
        final: previous && measured ? { expected: previous, actual: measured } : null,
        peakTravelMm,
        peakSpeedMmS,
      }
    },
  }
}
