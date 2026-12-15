import { z } from 'zod'
import { driveResponse, peak, type Peak } from './drive-reference.js'
import { crossingFields, jointCrossing, type JointReadings } from './joint-crossing.js'

export const freeHingeSchema = z
  .strictObject({
    joint: crossingFields.joint,
    at: crossingFields.at.min(-Math.PI).max(Math.PI),
    direction: crossingFields.direction,
  })
  .describe(
    'Compare a fixed-base velocity hinge with unloaded motion about the pivot. Mark in radians. Excludes other torques, stops and attached loads.',
  )

const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))
type State = { angleRad: number; speedRadS: number }

export function freeHinge(
  watch: z.output<typeof freeHingeSchema>,
  dt: number,
  inertiaKgMm2: number,
  motor: { velocity: number; damping: number; maxEffort: number },
) {
  const cap = motor.maxEffort / inertiaKgMm2
  if (!Number.isFinite(cap) || cap <= 0) throw Error('Invalid hinge acceleration limit')
  const { joint, at, direction } = watch
  const mark = { ...watch, metric: 'angleRad' as const }
  let origin: State | undefined, previous: State | undefined, measured: State | undefined
  let samples = 0,
    changes = 0,
    segmentTick = 0,
    target = motor.velocity
  let expectedTick: number | null = null,
    actualTick: number | null = null,
    firstAmbiguousTick: number | null = null
  let peakAngleRad: Peak | null = null,
    peakSpeedRadS: Peak | null = null
  let firstCrossingMismatch: { tick: number; expected: boolean; actual: boolean } | null = null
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
      if (!a.active || !b.active) throw Error('Hinge reference requires an active joint at tick ' + tick)
      origin ??= { angleRad: a.angleRad!, speedRadS: a.speedRadS! }
      const { position, speed } = driveResponse(
        origin.angleRad,
        origin.speedRadS,
        (tick - segmentTick) * dt,
        target,
        motor.damping,
        cap,
        0,
      )
      const prior = previous?.angleRad ?? origin.angleRad
      const turn = 2 * Math.PI
      // Count periodic marks on the unwrapped reference arc, excluding the starting point.
      const crossed =
        direction === 'rising'
          ? Math.floor((position - at) / turn) > Math.floor((prior - at) / turn)
          : Math.ceil((position - at) / turn) < Math.ceil((prior - at) / turn)
      const actual = !!jointCrossing(mark, before, after)
      if (Math.abs(position - prior) >= Math.PI) firstAmbiguousTick ??= tick
      if (crossed) expectedTick ??= tick
      if (actual) actualTick ??= tick
      if (crossed !== actual) firstCrossingMismatch ??= { tick, expected: crossed, actual }
      measured = { angleRad: b.angleRad!, speedRadS: b.speedRadS! }
      const angle = wrap(position)
      peakAngleRad = peak(
        peakAngleRad,
        tick,
        angle,
        measured.angleRad,
        Math.abs(wrap(angle - measured.angleRad)),
      )
      peakSpeedRadS = peak(peakSpeedRadS, tick, speed, measured.speedRadS)
      previous = { angleRad: position, speedRadS: speed }
      samples = tick
    },
    report() {
      return {
        ...watch,
        inertiaKgMm2,
        samples,
        changes,
        expectedTick,
        actualTick,
        firstCrossingMismatch,
        firstAmbiguousTick,
        peakAngleRad,
        peakSpeedRadS,
        final:
          previous && measured
            ? {
                expected: { angleRad: wrap(previous.angleRad), speedRadS: previous.speedRadS },
                actual: measured,
              }
            : null,
      }
    },
  }
}
