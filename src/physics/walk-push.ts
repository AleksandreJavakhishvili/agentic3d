import type { Vector3 } from 'three'
import { z } from 'zod'
import { id } from '../id.js'
import type { Scene } from '../types.js'

export const walkPushFields = {
  entity: id,
  source: id.optional().describe('Animated obstacle owner. Omit to match any source.'),
  minDistanceMm: z
    .number()
    .nonnegative()
    .optional()
    .describe('Minimum total push travel from one source in a tick, in mm.'),
}
export type WalkPushQuery = z.output<z.ZodObject<typeof walkPushFields>>
export type WalkPush = {
  entity: string
  source: string
  firstSubstep: number
  lastSubstep: number
  distanceMm: number
  deltaMm: [number, number, number]
}

export function validateWalkPush(
  bodies: NonNullable<Scene['physics']>['bodies'] | undefined,
  { entity, source }: WalkPushQuery,
) {
  const actor = bodies?.[entity]
  if (actor?.type !== 'kinematic' || !actor.walk) throw Error('Expected walking character ' + entity)
  if (source === undefined) return
  const obstacle = bodies?.[source]
  if (obstacle?.type !== 'kinematic' || obstacle.walk || obstacle.sensor)
    throw Error('Expected animated solid ' + source)
}

function copy(hit: WalkPush): WalkPush {
  return { ...hit, deltaMm: [...hit.deltaMm] }
}

// Aggregate the actual corrections, including short arc segments. Keep
// records alive through rule actions and clear at the next physics tick.
export function walkPushLog(entity: string) {
  const rows = new Map<string, WalkPush>()
  return {
    clear: () => rows.clear(),
    add(source: string, substep: number, delta: Vector3, fraction: number) {
      const distance = delta.length() * fraction
      if (!distance) return
      let row = rows.get(source)
      if (!row) {
        row = {
          entity,
          source,
          firstSubstep: substep,
          lastSubstep: substep,
          distanceMm: 0,
          deltaMm: [0, 0, 0],
        }
        rows.set(source, row)
      }
      row.lastSubstep = substep
      row.distanceMm += distance
      for (let i = 0; i < 3; i++) row.deltaMm[i] += delta.getComponent(i) * fraction
    },
    snapshot: () => (rows.size ? Array.from(rows.values(), copy) : undefined),
    match({ source, minDistanceMm = 0 }: WalkPushQuery) {
      for (const row of rows.values())
        if ((source === undefined || row.source === source) && row.distanceMm >= minDistanceMm)
          return copy(row)
    },
  }
}
