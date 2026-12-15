import { z } from 'zod'
import { expandedPhysics } from '../game/prefabs.js'
import { id } from '../id.js'
import type { PhysicsWorld } from '../physics.js'
import type { Frame } from '../types.js'
import { fixedBatch } from './rigid-runtime.js'

const direction = z
  .tuple([z.number(), z.number(), z.number()])
  .describe('Direction into free space, normalized automatically')
export const ballisticSchema = z
  .strictObject({
    body: id,
    toleranceMm: z.number().nonnegative(),
    rolling: z
      .strictObject({
        normal: direction,
        radiusMm: z.number().positive(),
        friction: z
          .number()
          .nonnegative()
          .describe('Effective Coulomb coefficient for the contact pair'),
        toleranceMmS: z.number().nonnegative(),
        toleranceRadS: z.number().nonnegative(),
      })
      .optional()
      .describe(
        'Continuous plane support for a solid sphere or sideways cylinder. Mutually exclusive with plane.',
      ),
    plane: z
      .strictObject({
        normal: direction,
        centerOffsetMm: z
          .number()
          .describe('Signed distance from origin to the plane traced by the body center at contact'),
        restitution: z.number().min(0).max(1),
      })
      .optional(),
  })
  .describe(
    'Compare center motion every tick against constant scene gravity and optional frictionless rebounds or sliding and rolling. Ignores other forces and game commands.',
  )

type Reading = {
  tick: number
  actualMm: number[]
  expectedMm: number[]
  errorMm: number
  velocity?: { actualMmS: number[]; expectedMmS: number[]; errorMmS: number }
  spin?: { actualRadS: number[]; expectedRadS: number[]; errorRadS: number }
}

export function watchBallistic(
  frame: Frame,
  world: Pick<PhysicsWorld, 'motion' | 'dt'>,
  options: z.input<typeof ballisticSchema>,
) {
  const { body, plane, rolling, toleranceMm } = ballisticSchema.parse(options)
  const physics = expandedPhysics(frame.scene)
  if (physics?.bodies[body]?.type !== 'dynamic')
    throw Error('Ballistic reference requires a dynamic body: ' + body)
  const start = world.motion(body)
  if (!start.enabled) throw Error('Ballistic reference requires an enabled body: ' + body)
  const config = physics.bodies[body]
  if (rolling && plane) throw Error('Choose either rolling or plane')
  if (rolling && (config.shape === 'box' || config.compound || config.rotationAxis))
    throw Error('Rolling requires a standalone sphere or cylinder with free rotation')
  const batch = rolling ? fixedBatch('rolling_reference_v1', 45) : fixedBatch('ballistic_v1', 23)
  const p = batch.packet
  p.set(start.centerMm, 1)
  p.set(start.velocityMmS, 4)
  p.set(physics.gravity, 7)
  if (plane) p.set([1, ...plane.normal, plane.centerOffsetMm, plane.restitution], 10)
  if (rolling) {
    p.set([...rolling.normal, rolling.radiusMm, rolling.friction, config.shape === 'sphere' ? 1 : 2], 10)
    p.set(start.spinRadS, 23)
    p.set(start.orientation, 26)
  }
  let peakVelocity: Reading, peakSpin: Reading
  let peak: Reading,
    last: Reading,
    firstMismatch: Reading | null = null,
    count = 0,
    norm = 0
  function inspect(tick: number) {
    const state = tick ? world.motion(body) : start
    if (!state.enabled) throw Error('Ballistic reference body disabled at tick ' + tick)
    p[0] = tick * world.dt
    p.set(state.centerMm, 16)
    if (rolling) {
      p.set(state.velocityMmS, 30)
      p.set(state.spinRadS, 33)
    }
    if (batch.run() < 0)
      throw Error(
        rolling
          ? 'Invalid rolling reference. Check inward gravity, tangential velocity, slip along the slope and cylinder alignment.'
          : 'Invalid ballistic reference. Check finite motion, a nonzero plane normal, gravity toward the plane and the initial center above or on it.',
      )
    const errorMm = p[22]
    last = { tick, errorMm, actualMm: state.centerMm, expectedMm: Array.from(p.subarray(19, 22)) }
    if (!count || errorMm > peak.errorMm) peak = last
    if (rolling) {
      last.velocity = {
        actualMmS: state.velocityMmS,
        expectedMmS: Array.from(p.subarray(36, 39)),
        errorMmS: p[42],
      }
      last.spin = {
        actualRadS: state.spinRadS,
        expectedRadS: Array.from(p.subarray(39, 42)),
        errorRadS: p[43],
      }
      if (!count || p[42] > peakVelocity.velocity!.errorMmS) peakVelocity = last
      if (!count || p[43] > peakSpin.spin!.errorRadS) peakSpin = last
    }
    if (
      !firstMismatch &&
      (errorMm > toleranceMm ||
        (rolling && (p[42] > rolling.toleranceMmS || p[43] > rolling.toleranceRadS)))
    )
      firstMismatch = last
    norm = Math.hypot(norm, errorMm)
    count++
  }
  inspect(0)
  return {
    inspect,
    report: () => ({
      body,
      plane,
      ...(rolling && {
        rolling: {
          ...rolling,
          shape: config.shape,
          initialSpinRadS: start.spinRadS,
          initialSlipEndSeconds: p[44] < 0 ? null : p[44],
          peakVelocity,
          peakSpin,
        },
      }),
      gravityMmS2: physics.gravity,
      toleranceMm,
      initialCenterMm: start.centerMm,
      initialVelocityMmS: start.velocityMmS,
      count,
      peak,
      rmsMm: norm / Math.sqrt(count),
      firstMismatch,
      passed: !firstMismatch,
      final: last,
    }),
  }
}
