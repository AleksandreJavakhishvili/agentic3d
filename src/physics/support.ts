import { z } from 'zod'
import { id } from '../id.js'
import type { Frame, Scene } from '../types.js'
import type { WalkState } from './walk.js'

export const supportFields = {
  entity: id,
  phase: z
    .enum(['begin', 'end'])
    .describe('Enter or leave support. An unfiltered watch detects landing or becoming airborne.'),
  ground: id.optional().describe('Restrict support to this solid rigid body.'),
  triangles: z
    .array(z.int().nonnegative())
    .min(1)
    .max(256)
    .optional()
    .describe('Treat these zero-based mesh faces on ground as one region.'),
}
const watches = z.array(z.object(supportFields)).max(257)
export type SupportWatch = z.output<typeof watches>[number]
export type SupportHit = {
  entity: string
  phase: SupportWatch['phase']
  ground: string
  triangle?: number
  substep: number
}

export function validateSupport(
  frame: Frame,
  bodies: NonNullable<Scene['physics']>['bodies'],
  { entity, ground, triangles }: SupportWatch,
) {
  const actor = bodies[entity]
  if (actor?.type !== 'kinematic' || !actor.walk) throw Error('Expected walking character ' + entity)
  if (!ground) {
    if (triangles) throw Error('Support triangles require a ground body')
    return
  }
  const target = bodies[ground]
  if (!Object.hasOwn(bodies, ground) || target.sensor || ground === entity)
    throw Error('Expected a different solid ground body: ' + ground)
  if (!triangles) return
  if (target.type === 'dynamic' || target.contactSurface !== 'mesh')
    throw Error('Support triangles require a mesh contact surface: ' + ground)
  const count = frame.model.meshes[frame.model.objects[ground].mesh].indices.length / 3
  if (triangles.some((i) => i >= count)) throw Error('Support triangle outside mesh: ' + ground)
}

// Compare the live controller states on either side of each substep.
// Reading the actual starting state also keeps resets from inventing exits.
export function supportMonitor(
  frame: Frame,
  bodies: NonNullable<Scene['physics']>['bodies'],
  requests: readonly SupportWatch[],
) {
  const rows = watches.parse(requests).map((q) => {
    validateSupport(frame, bodies, q)
    const region = q.triangles && new Set(q.triangles)
    function inside(ground: string | null, face?: number) {
      return (
        ground !== null &&
        (!q.ground || ground === q.ground) &&
        (!region || (face !== undefined && region.has(face)))
      )
    }
    return { q, inside, hit: undefined as SupportHit | undefined }
  })
  return {
    start() {
      for (const row of rows) row.hit = undefined
    },
    inspect(
      entity: string,
      previous: string | null,
      previousFace: number | undefined,
      state: WalkState,
      substep: number,
    ) {
      for (const row of rows) {
        if (row.hit || row.q.entity !== entity) continue
        const begin = row.q.phase === 'begin'
        if (
          row.inside(previous, previousFace) === begin ||
          row.inside(state.ground, state.groundTriangle) !== begin
        )
          continue
        const triangle = begin ? state.groundTriangle : previousFace
        row.hit = {
          entity,
          phase: row.q.phase,
          ground: (begin ? state.ground : previous)!,
          substep,
          ...(triangle !== undefined && { triangle }),
        }
      }
    },
    hit(index: number) {
      const hit = rows[index]?.hit
      return hit && { ...hit }
    },
  }
}
