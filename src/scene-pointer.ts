import { z } from 'zod'

export const scenePointer = z
  .string()
  .max(240)
  .refine((path) => path.length <= 240, 'Scene pointers must fit in 240 UTF-16 units')
  .regex(/^(?:\/(?:[^~/]|~[01])*)+$/, 'Expected a scene JSON Pointer, e.g. /materials/stone/color')

// Zod records silently drop __proto__, which is not a valid scene pointer.
export const numericUpdates = z
  .preprocess(
    (input: Record<string, number>) =>
      input != null && Object.hasOwn(input, '__proto__') ? null : input,
    z.record(
      scenePointer.refine((path) => !/^\/(version|generator)(\/|$)/.test(path), 'Read-only scene root'),
      z.number(),
    ),
  )
  .refine((updates) => {
    const count = Object.keys(updates).length
    return count >= 1 && count <= 32
  }, 'Expected 1–32 numeric updates')
  .describe(
    'Replace existing numeric fields by scene JSON Pointer after all other changes (1–32 entries).',
  )

export function pointerParts(path: string) {
  return path
    .slice(1)
    .split('/')
    .map((key) => key.replaceAll('~1', '/').replaceAll('~0', '~'))
}

export function child(value: unknown, key: string): unknown {
  if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined
  if (Array.isArray(value) && !/^(0|[1-9][0-9]*)$/.test(key)) return undefined
  return Reflect.get(value, key)
}

export function readPath(scene: unknown, parts: string[]) {
  return parts.reduce<unknown>(child, scene)
}
