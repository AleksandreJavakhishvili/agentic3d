import { z } from 'zod'
import { id } from '../id.js'

const limit = 16
export const layerList = z
  .array(id)
  .max(limit)
  .refine((names) => new Set(names).size === names.length, 'Duplicate collision layer')
export const layerFields = {
  layer: id.optional().describe('Collision layer name. Defaults to default.'),
  collidesWith: layerList
    .optional()
    .describe('Allowed layers. Omit for all, use [] for none. Both bodies must agree.'),
}

type Membership = { layer?: string }

// Resolve after prefab expansion. Only names are persisted in the project.
export function collisionLayers(bodies: Record<string, Membership>) {
  const names = [...new Set(Object.values(bodies).map((b) => b.layer ?? 'default'))].sort()
  if (names.length > limit) throw Error('Expected at most 16 collision layers')
  const bits = new Map(names.map((name, i) => [name, 1 << i]))
  function bit(name: string) {
    const value = bits.get(name)
    if (value === undefined) throw Error('Unknown collision layer ' + name)
    return value
  }
  return (body: Membership, allowed?: string[]) => {
    const mask = allowed === undefined ? 0xffff : allowed.reduce((v, name) => v | bit(name), 0)
    return ((bit(body.layer ?? 'default') << 16) | mask) >>> 0
  }
}

export function canCollide(a: number, b: number) {
  return !!((a >>> 16) & b) && !!((b >>> 16) & a)
}
