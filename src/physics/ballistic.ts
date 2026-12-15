import { z } from 'zod'
import { expandedPhysics } from '../game/prefabs.js'
import { id } from '../id.js'
import type { PhysicsWorld } from '../physics.js'
import type { Frame } from '../types.js'
import { fixedBatch } from './rigid-runtime.js'

export const ballisticSchema = z
  .strictObject({
    body: id,
    toleranceMm: z.number().nonnegative(),
    plane: z
      .strictObject({
        normal: z
          .tuple([z.number(), z.number(), z.number()])
          .describe('Direction into free space, normalized automatically'),
        centerOffsetMm: z
          .number()
          .describe('Signed distance from origin to the plane traced by the body center at contact'),
        restitution: z.number().min(0).max(1),
      })
      .optional(),
  })
  .describe(
    'Compare center motion every tick against constant scene gravity and optional frictionless rebounds. Ignores other forces and game commands.',
  )

type Reading = { tick: number; actualMm: number[]; expectedMm: number[]; errorMm: number }

export function watchBallistic(
  frame: Frame,
  world: Pick<PhysicsWorld, 'motion' | 'dt'>,
  options: z.input<typeof ballisticSchema>,
) {
  const { body, plane, toleranceMm } = ballisticSchema.parse(options)
  const physics = expandedPhysics(frame.scene)
  if (physics?.bodies[body]?.type !== 'dynamic')
    throw Error('Ballistic reference requires a dynamic body: ' + body)
  const start = world.motion(body)
  if (!start.enabled) throw Error('Ballistic reference requires an enabled body: ' + body)
  const batch = fixedBatch('ballistic_v1', 23)
  const p = batch.packet
  p.set(start.centerMm, 1)
  p.set(start.velocityMmS, 4)
  p.set(physics.gravity, 7)
  if (plane) p.set([1, ...plane.normal, plane.centerOffsetMm, plane.restitution], 10)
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
    if (batch.run() < 0)
      throw Error(
        'Invalid ballistic reference. Check finite motion, a nonzero plane normal, gravity toward the plane and the initial center above or on it.',
      )
    const errorMm = p[22]
    last = { tick, errorMm, actualMm: state.centerMm, expectedMm: Array.from(p.subarray(19, 22)) }
    if (!count || errorMm > peak.errorMm) peak = last
    if (!firstMismatch && errorMm > toleranceMm) firstMismatch = last
    norm = Math.hypot(norm, errorMm)
    count++
  }
  inspect(0)
  return {
    inspect,
    report: () => ({
      body,
      plane,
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
