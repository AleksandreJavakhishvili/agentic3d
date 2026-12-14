import { z } from 'zod'
import type { Vector3 } from 'three'
import { stageSampler } from '../animation.js'
import { id } from '../id.js'
import type { Scene } from '../types.js'

const coordinate = z.number().min(-10000).max(10000)
const vector = z.tuple([coordinate, coordinate, coordinate])
export const followSchema = z.strictObject({
  entity: id.optional().describe('World-space object to track. Defaults to the player.'),
  axes: z.enum(['x', 'y', 'z', 'xy', 'xz', 'yz', 'xyz']).default('xy'),
  offset: vector.default([0, 0, 0]),
  deadZone: vector
    .refine((v) => v.every((n) => n >= 0), 'Expected nonnegative half widths')
    .default([0, 0, 0]),
  halfLife: z
    .number()
    .min(0)
    .max(60)
    .default(0)
    .describe('Seconds to halve the tracking error. Zero snaps.'),
  bounds: z
    .strictObject({ min: vector, max: vector })
    .refine(({ min, max }) => min.every((v, i) => v <= max[i]), 'Inverted camera bounds')
    .optional(),
})

const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x))

export function createFollower(scene: Scene, config: z.output<typeof followSchema>, dt: number) {
  const { axes, offset, deadZone, halfLife, bounds } = config
  const active = [0, 1, 2].filter((i) => axes.includes('xyz'[i]))
  const anchor = [...scene.camera.target]
  const alpha = halfLife === 0 ? 1 : -Math.expm1((-Math.LN2 * dt) / halfLife)
  const stage = stageSampler(scene)
  return {
    advance(position: Vector3, snap: boolean) {
      for (const i of active) {
        const desired = position.getComponent(i) + offset[i]
        const radius = deadZone[i]
        let goal = snap ? desired : clamp(anchor[i], desired - radius, desired + radius)
        if (bounds) goal = clamp(goal, bounds.min[i], bounds.max[i])
        anchor[i] = snap ? goal : anchor[i] + alpha * (goal - anchor[i])
      }
    },
    camera(seconds: number) {
      // Apply authored camera motion relative to the moving anchor. Keep the
      // eye-target vector intact at the limits of the portable scene format.
      const { camera } = stage(seconds)
      for (const i of active) {
        const eye = camera.eye[i],
          target = camera.target[i]
        const delta = clamp(
          anchor[i] - scene.camera.target[i],
          -10000 - Math.min(eye, target),
          10000 - Math.max(eye, target),
        )
        camera.eye[i] += delta
        camera.target[i] += delta
      }
      return camera
    },
  }
}
