import { original, qualified, deliver } from './fixture.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { auditSessions } from '../audit-sessions.mjs'

await auditSessions({
  first: 3,
  deliver,
  limits: { calls: 8, firstMs: 120000, nextMs: 90000 },
  reference(home, revision) {
    assert.equal(readFileSync(join(home, 'draft.json'), 'utf8'), JSON.stringify(qualified))
    const scene = structuredClone(original)
    scene.materials.Lacquer.color = '#264ac2'
    if (revision === 4) scene.materials.Mint.color = '#ffcf52'
    return scene
  },
})
