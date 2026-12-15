import { z } from 'zod'
import { crossingFields, crossesThreshold, type JointReadings } from './joint-crossing.js'
import type { Scene } from '../types.js'

export const freeSliderSchema = z
  .strictObject({
    joint: crossingFields.joint,
    at: crossingFields.at,
    direction: crossingFields.direction,
  })
  .describe(
    'Compare a velocity slider to an unloaded, unbounded reference following the replay commands. Mark in mm. External loads, contacts and stops are excluded from the reference.',
  )

type State = { travelMm: number; speedMmS: number }
type Peak = { tick: number; expected: number; actual: number; absoluteError: number }

// Closed form from the start of a constant command. Never feed simulated
// positions or velocities back into the reference after initialization.
function response(start: State, seconds: number, target: number, damping: number, cap: number) {
  const error = target - start.speedMmS
  const acceleration = Math.sign(error) * cap
  const capped = Math.min(seconds, Math.max(0, Math.abs(error) / cap - 1 / damping))
  const speed = start.speedMmS + acceleration * capped
  const travel = start.travelMm + 0.5 * (start.speedMmS + speed) * capped
  const t = seconds - capped
  const z = damping * t
  const gain = -Math.expm1(-z)
  // Avoid losing the entire displacement near rest for very small z.
  const mean = z < 1e-4 ? z * (0.5 - z / 6 + (z * z) / 24) : 1 - gain / z
  return {
    speedMmS: speed + (target - speed) * gain,
    travelMm: travel + t * (speed + (target - speed) * mean),
  }
}

export function freeSlider(physics: Scene['physics'], watch: z.output<typeof freeSliderSchema>) {
  const { joint, at, direction } = watch
  const config = physics?.joints?.[joint]
  if (!physics || config?.type !== 'slider' || !config.motor || !('velocity' in config.motor))
    throw Error('Expected velocity slider ' + joint)
  const body = physics.bodies[config.b]
  if (physics.bodies[config.a]?.type !== 'fixed' || body?.type !== 'dynamic')
    throw Error('Slider reference requires a fixed A and dynamic B')
  const cap = config.motor.maxEffort / body.mass
  const { damping } = config.motor
  let target = config.motor.velocity
  let origin: State | undefined, previous: State | undefined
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
      const expected = response(origin, (tick - segmentTick) * physics.dt, target, damping, cap)
      if (crossesThreshold(direction, previous?.travelMm ?? origin.travelMm, expected.travelMm, at))
        expectedTick ??= tick
      if (crossesThreshold(direction, a.travelMm!, b.travelMm!, at)) actualTick ??= tick
      peakTravelMm = peak(peakTravelMm, tick, expected.travelMm, b.travelMm!)
      peakSpeedMmS = peak(peakSpeedMmS, tick, expected.speedMmS, b.speedMmS!)
      previous = expected
      samples = tick
    },
    report() {
      return { ...watch, samples, changes, expectedTick, actualTick, peakTravelMm, peakSpeedMmS }
    },
  }
}
