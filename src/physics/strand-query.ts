import { id } from '../id.js'
import type { Frame } from '../types.js'

export const strandSolidFields = {
  entity: id.describe('Dynamic fiber layer'),
  body: id.optional().describe('Limit to one configured solid contact owner'),
}

export function validateStrandSolid(frame: Frame, query: { entity: string; body?: string }) {
  const targets = frame.scene.fibers?.[query.entity]?.dynamics?.solidContacts
  if (!targets?.length || (query.body !== undefined && !targets.includes(query.body)))
    throw Error('Expected solidContacts for strand query: ' + query.entity)
}
