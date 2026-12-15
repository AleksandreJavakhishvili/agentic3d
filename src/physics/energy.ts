import { Vector3 } from 'three'
import type { PhysicsInput, Solver } from '../physics.js'
import type { Loads } from './forces.js'
import { bodyProperties } from './impulse.js'
import { rigidState } from './impact-audit.js'
import type { springSystem } from './springs.js'
import type { strandSystem } from './strands.js'

// Use kg mm²/s² internally. Convert all reported quantities to joules.
const joule = 1e-6

/** One converged velocity solve. Linear units are kg mm/s and mm/s.
 * Angular units are kg mm²/s and rad/s. */
export type MotorImpulse = {
  name: string
  type: 'hinge' | 'slider'
  seconds: number
  impulse: number
  speedBefore: number
  /** Raw pre-solve speed when using interval-start or lock-projected speed for work. */
  speedBeforeSolve?: number
  speedAfter: number
  workJ: number
}
export type MotorSink = (sample: MotorImpulse) => void

export function energyAudit(
  input: PhysicsInput,
  solver: Solver,
  disabled: ReadonlySet<string>,
  springs: ReturnType<typeof springSystem>,
  strands: ReturnType<typeof strandSystem>,
  onMotor?: MotorSink,
) {
  if (input.instances.some(({ config }) => config.type === 'dynamic' && config.vehicle))
    throw Error('Energy accounting does not cover wheel suspension and drive')
  const motors = new Map<string, { deliveredJ: number; absorbedJ: number }>()
  for (const { name, config } of input.joints ?? [])
    if ('motor' in config && config.motor) motors.set(name, { deliveredJ: 0, absorbedJ: 0 })
  if (motors.size && !solver.observeMotors) throw Error('Energy accounting does not cover joint motors')
  if (input.cloth.length) throw Error('Energy accounting does not cover cloth')
  if (input.instances.some((b) => b.drive) || strands?.driven)
    throw Error('Energy accounting requires undriven supports and fiber roots')
  if (strands && !strands.massKg)
    throw Error('Energy accounting requires physics.strandNodeMassKg for dynamic fibers')
  const gravity = new Vector3(...input.gravity)
  const props = input.instances.map(bodyProperties)
  function measure() {
    let rigidKineticJ = 0,
      gravityJ = 0
    const motions = input.instances.map(({ name, config }, i) => {
      const motion = solver.motion(i)
      if (name === input.instances[i].owner && config.type === 'dynamic' && !disabled.has(name)) {
        const body = { ...props[i], ...motion, inverse: motion.orientation.clone().invert() }
        rigidKineticJ += rigidState(body).energy * joule
        gravityJ -= config.mass * gravity.dot(motion.position) * joule
      }
      return motion
    })
    const springJ = (springs?.potential(motions, disabled) ?? 0) * joule
    const nodes = strands?.energy()
    const fiberKineticJ = (nodes?.kinetic ?? 0) * joule
    const fiberSpringJ = (nodes?.elastic ?? 0) * joule
    gravityJ += (nodes?.potential ?? 0) * joule
    const totalJ = rigidKineticJ + fiberKineticJ + springJ + fiberSpringJ + gravityJ
    if (!Number.isFinite(totalJ)) throw Error('Nonfinite mechanical energy')
    return {
      motions,
      reading: { rigidKineticJ, fiberKineticJ, springJ, fiberSpringJ, gravityJ, totalJ },
    }
  }
  let current = measure()
  const initialJ = current.reading.totalJ
  let inputJ = 0,
    forceWorkJ = 0,
    torqueWorkJ = 0,
    motorWorkJ = 0,
    sampledMotorJ = 0,
    residualJ = 0
  if (motors.size)
    solver.observeMotors!((sample) => {
      const workJ = sample.impulse * (sample.speedBefore + sample.speedAfter) * 0.5 * joule
      if (!Number.isFinite(workJ)) throw Error('Nonfinite motor work')
      const account = motors.get(sample.name)!
      if (workJ >= 0) account.deliveredJ += workJ
      else account.absorbedJ -= workJ
      motorWorkJ += workJ
      onMotor?.({ ...sample, workJ })
    })
  const peakGain = { tick: 0, substep: 0, valueJ: 0 }
  const peakRise = { ...peakGain, rigidJ: 0, attachmentJ: 0, contactKineticJ: 0, contactPotentialJ: 0 }
  let rigid: ReturnType<typeof measure> | undefined
  let attached: ReturnType<typeof measure> | undefined
  const travel = new Vector3()
  let samples = 0
  return {
    // Discrete inputs include authored impulses and game state changes.
    boundary() {
      const next = measure()
      inputJ += next.reading.totalJ - current.reading.totalJ
      current = next
    },
    afterRigid() {
      if (strands) rigid = measure()
    },
    afterAttachment() {
      attached = measure()
    },
    sample(tick: number, substep: number, loads?: Loads) {
      const next = measure()
      const workBefore = forceWorkJ + torqueWorkJ + sampledMotorJ
      sampledMotorJ = motorWorkJ
      const integrated = rigid ?? next
      if (loads)
        for (const [i, { force, moment }] of loads) {
          const a = current.motions[i],
            b = integrated.motions[i]
          forceWorkJ += force.dot(travel.subVectors(b.position, a.position)) * joule
          // Trapezoidal angular work for held world torques.
          torqueWorkJ += moment.dot(travel.addVectors(a.spin, b.spin)) * input.dt * 0.5 * joule
        }
      const previous = residualJ
      const start = current.reading.totalJ
      current = next
      residualJ = current.reading.totalJ - initialJ - inputJ - forceWorkJ - torqueWorkJ - motorWorkJ
      if (!Number.isFinite(residualJ)) throw Error('Nonfinite work balance')
      const rise = residualJ - previous
      if (residualJ > peakGain.valueJ) Object.assign(peakGain, { tick, substep, valueJ: residualJ })
      if (rise > peakRise.valueJ) {
        const beforeContact = (attached ?? next).reading
        const contactKineticJ =
          next.reading.rigidKineticJ -
          beforeContact.rigidKineticJ +
          (next.reading.fiberKineticJ - beforeContact.fiberKineticJ)
        Object.assign(peakRise, {
          tick,
          substep,
          valueJ: rise,
          rigidJ:
            integrated.reading.totalJ - start - (forceWorkJ + torqueWorkJ + motorWorkJ - workBefore),
          attachmentJ: beforeContact.totalJ - integrated.reading.totalJ,
          contactKineticJ,
          contactPotentialJ: next.reading.totalJ - beforeContact.totalJ - contactKineticJ,
        })
      }
      samples++
    },
    read: () => ({
      ...current.reading,
      initialJ,
      inputJ,
      forceWorkJ,
      torqueWorkJ,
      motorWorkJ,
      ...(motors.size
        ? { motors: Object.fromEntries(Array.from(motors, ([name, m]) => [name, { ...m }])) }
        : {}),
      residualJ,
      samples,
      peakGain: { ...peakGain },
      peakRise: { ...peakRise },
    }),
  }
}

export type EnergyReading = ReturnType<ReturnType<typeof energyAudit>['read']>
