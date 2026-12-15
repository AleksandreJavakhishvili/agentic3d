import { attachments, fixedAssembly } from './reference-assembly.js'
import { referenceLoads } from './reference-loads.js'
import { driveReference, peak, type Peak } from './drive-reference.js'
import { z } from 'zod'
import { crossingFields, crossesThreshold, type JointReadings } from './joint-crossing.js'
import { Matrix4, Quaternion, Vector3 } from 'three'
import type { Frame, Scene } from '../types.js'

export const freeSliderSchema = z
  .strictObject({
    attachments,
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
type Physics = NonNullable<Scene['physics']>
function loadSchedule(
  physics: Physics,
  model: Frame['model'],
  joint: Extract<NonNullable<Physics['joints']>[string], { type: 'slider' }>,
  mass: number,
  targets: ReadonlySet<string>,
) {
  function rotation(name: string) {
    const q = new Quaternion()
    new Matrix4().fromArray(model.objects[name].matrix).decompose(new Vector3(), q, new Vector3())
    return q.normalize()
  }
  const axis = new Vector3(...joint.axis).normalize().applyQuaternion(rotation(joint.a))
  const localAxes = new Map(
    [...targets].map((name) => [name, axis.clone().applyQuaternion(rotation(name).invert())]),
  )
  const gravity = axis.dot(new Vector3(...physics.gravity))
  return referenceLoads(
    physics,
    targets,
    { constant: gravity },
    (f) => {
      const direction = f.space === 'local' ? localAxes.get(f.target)! : axis
      return { constant: (direction.dot(new Vector3(...f.newtons)) * 1000) / mass }
    },
    (i) => ({ constant: axis.dot(new Vector3(...i.vector)) / mass }),
  )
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
  const assembly = watch.attachments && fixedAssembly(physics, config.b, joint)
  const mass = assembly?.massKg ?? body.mass
  const schedule = watch.loads
    ? loadSchedule(physics, model!, config, mass, assembly?.names ?? new Set([config.b]))
    : undefined
  const cap = config.motor.maxEffort / mass
  if (!Number.isFinite(cap) || cap <= 0) throw Error('Invalid slider acceleration limit')
  const drive = driveReference(joint, physics.dt, config.motor, cap, schedule)
  let previous: State | undefined
  let measured: State | undefined
  let firstCrossingMismatch: null | {
    tick: number
    expected: { beforeMm: number; afterMm: number }
    actual: { beforeMm: number; afterMm: number }
  } = null
  let expectedTick: number | null = null,
    actualTick: number | null = null
  let peakTravelMm: Peak | null = null,
    peakSpeedMmS: Peak | null = null
  return {
    onLoadCommand: drive.onLoadCommand,
    onMotorTarget: drive.onMotorTarget,
    onJointMotion(tick: number, before: JointReadings, after: JointReadings) {
      assembly?.check(tick, before, after)
      const a = before[joint],
        b = after[joint]
      if (!a.active || !b.active)
        throw Error('Slider reference requires an active joint at tick ' + tick)
      const {
        prior,
        position: travelMm,
        speed: speedMmS,
      } = drive.advance(tick, a.travelMm!, a.speedMmS!)
      const expected = { travelMm, speedMmS }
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
    },
    report() {
      const { samples, changes, impulseTicks, loadChanges } = drive.summary()
      return {
        ...watch,
        massKg: mass,
        ...(assembly && { assembly: assembly.report() }),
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
