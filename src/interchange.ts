import { z } from 'zod'
export const interchangeSchema = z.strictObject({
  namedMeshes: z
    .array(z.string().min(1).max(256))
    .max(2048)
    .refine((ids) => new Set(ids).size === ids.length, 'Use distinct mesh names')
    .optional()
    .describe('Give these object nodes matching mesh names without copying geometry buffers.'),
  clipName: z.string().trim().min(1).max(256).optional(),
  metalFactor: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('Metallic factor for metal materials in GLB only. Defaults to 1.'),
})

type Profile = z.infer<typeof interchangeSchema>

// Preserve all settings in the editable handoff. A static or partial GLB
// only consumes inherited settings that apply to that particular output.
export function resolveInterchange(
  saved: Profile | undefined,
  overrides: Profile | undefined,
  animated: boolean,
  selected?: ReadonlySet<string>,
) {
  if (!saved && !overrides) return {}
  const explicit = interchangeSchema.optional().parse(overrides)
  const handoff = { ...saved, ...explicit }
  const applied = { ...handoff }
  if (!animated && !explicit?.clipName) delete applied.clipName
  if (selected && !explicit?.namedMeshes && applied.namedMeshes)
    applied.namedMeshes = applied.namedMeshes.filter((name) => selected.has(name))
  return { handoff, applied }
}
