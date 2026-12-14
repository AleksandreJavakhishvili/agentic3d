import { z } from 'zod'
export const id = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
  .refine((k) => !Object.hasOwn(Object.prototype, k))
