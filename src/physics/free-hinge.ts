import { attachments, type FixedAssembly } from './reference-assembly.js'
import type { hingeLoads } from './reference-loads.js'
import { z } from 'zod'
import { driveReference, peak, type Peak } from './drive-reference.js'
import { crossingFields, jointCrossing, type JointReadings } from './joint-crossing.js'

export const freeHingeSchema = z
  .strictObject({
    attachments,
    loads: z
      .literal('scheduled')
      .optional()
      .describe('Include gravity and prescribed point forces and impulses about the hinge pivot.'),
    joint: crossingFields.joint,
    at: crossingFields.at.min(-Math.PI).max(Math.PI),
    direction: crossingFields.direction,
  })
  .describe(
    'Compare a fixed-base velocity hinge with ideal motion about the pivot. Mark in radians. Excludes stops, contacts and articulated loads.',
  )

const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))
type State = { angleRad: number; speedRadS: number }

export function freeHinge(
  watch: z.output<typeof freeHingeSchema>,
  dt: number,
  inertiaKgMm2: number,
  motor: { velocity: number; damping: number; maxEffort: number },
  schedule?: ReturnType<typeof hingeLoads>,
  assembly?: FixedAssembly,
) {
  if (watch.loads && !schedule) throw Error('Scheduled hinge loads require fitted pivot geometry')
  const cap = motor.maxEffort / inertiaKgMm2
  if (!Number.isFinite(cap) || cap <= 0) throw Error('Invalid hinge acceleration limit')
  const { joint, at, direction } = watch
  const mark = { ...watch, metric: 'angleRad' as const }
  const drive = driveReference(joint, dt, motor, cap, schedule)
  let previous: State | undefined, measured: State | undefined
  let expectedTick: number | null = null,
    actualTick: number | null = null,
    firstAmbiguousTick: number | null = null
  let peakAngleRad: Peak | null = null,
    peakSpeedRadS: Peak | null = null
  let firstCrossingMismatch: { tick: number; expected: boolean; actual: boolean } | null = null
  return {
    onLoadCommand: drive.onLoadCommand,
    onMotorTarget: drive.onMotorTarget,
    onJointMotion(tick: number, before: JointReadings, after: JointReadings) {
      assembly?.check(tick, before, after)
      const a = before[joint],
        b = after[joint]
      if (!a.active || !b.active) throw Error('Hinge reference requires an active joint at tick ' + tick)
      const { prior, position, speed } = drive.advance(tick, a.angleRad!, a.speedRadS!)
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
    },
    report() {
      const { samples, changes, impulseTicks, numericalTicks } = drive.summary()
      return {
        ...watch,
        ...(assembly && { assembly: assembly.report() }),
        inertiaKgMm2,
        ...(schedule && { impulseTicks, numericalTicks }),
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
