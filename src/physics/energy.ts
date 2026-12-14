import { Vector3 } from 'three'
import type { PhysicsInput, Solver } from '../physics.js'
import type { Loads } from './forces.js'
import { bodyProperties } from './impulse.js'
import { rigidState } from './impact-audit.js'
import type { springSystem } from './springs.js'
import type { strandSystem } from './strands.js'

// Use kg mm²/s² internally. Convert all reported quantities to joules.
const joule = 1e-6

export function energyAudit(
  input: PhysicsInput,
  solver: Solver,
  disabled: ReadonlySet<string>,
  springs: ReturnType<typeof springSystem>,
  strands: ReturnType<typeof strandSystem>,
) {
  if (input.instances.some(({ config }) => config.type === 'dynamic' && config.vehicle))
    throw Error('Energy accounting does not cover wheel suspension and drive')
  if (input.joints?.some(({ config }) => 'motor' in config && config.motor))
    throw Error('Energy accounting does not cover joint motors')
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
    residualJ = 0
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
      const workBefore = forceWorkJ + torqueWorkJ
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
      residualJ = current.reading.totalJ - initialJ - inputJ - forceWorkJ - torqueWorkJ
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
          rigidJ: integrated.reading.totalJ - start - (forceWorkJ + torqueWorkJ - workBefore),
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
      residualJ,
      samples,
      peakGain: { ...peakGain },
      peakRise: { ...peakRise },
    }),
  }
}

export type EnergyReading = ReturnType<ReturnType<typeof energyAudit>['read']>
