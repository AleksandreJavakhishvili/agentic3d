import { z } from 'zod'

export const rotationAxis = z.enum(['x', 'y', 'z', 'locked'])
export type RotationAxis = z.infer<typeof rotationAxis>
