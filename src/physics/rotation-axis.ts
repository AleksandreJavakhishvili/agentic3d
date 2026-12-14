import { z } from 'zod'

export const rotationAxis = z.enum(['x', 'y', 'z', 'locked'])
export type RotationAxis = z.infer<typeof rotationAxis>

// A stationary world constraint can supply angular impulse only along locked axes.
export function reactionImpulse(axis: RotationAxis, residual: import('three').Vector3) {
  if (axis !== 'locked') residual[axis] = 0
  return residual.toArray()
}
