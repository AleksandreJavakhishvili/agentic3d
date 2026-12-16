import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { checkFeeder } from '../feeder/check.mjs'
import { checkRevision } from '../sway/check-revision.mjs'
import { rotatingLoads, supportCheck } from '../sway/loads.mjs'
import { evaluate, glb, auditGlbSupport } from '../../src/sdk.ts'

const file = (name) => new URL(name, import.meta.url)
const read = (name) => readFileSync(file(name))
const original = JSON.parse(read('../sway/agentic3d/result.json'))
const scores = {}
for (const kind of ['feeder', 'sway']) {
  for (const phase of ['before', 'after']) {
    const base = kind + '/' + phase + '/result.'
    const bytes = read(base + 'glb')
    const frame = evaluate(JSON.parse(read(base + 'json')))
    assert.deepEqual(bytes, await glb(frame, { shot: false, motion: { fps: 72 } }))
    if (phase === 'after') assert.deepEqual(bytes, read(kind + '/before/result.glb'))
    if (kind === 'feeder') {
      scores.feeder = await checkFeeder(bytes, 110, 88)
    } else {
      const { sha256, linkGapMm, bodyMaxMm, firstBoundsMm, sampleCount } = await checkRevision(
        file(base + 'glb'),
        0.72,
        72,
      )
      const support = {}
      for (const hz of [24, 48, 120, 240]) {
        const r = await auditGlbSupport(bytes, {
          ...supportCheck(rotatingLoads(original.parts), hz),
          summaryOnly: true,
        })
        assert(r.passed)
        support[hz] = r.timeline.find((t) => t.sample === r.lowestMarginSample).marginMm
        assert(support[hz] >= 2)
      }
      scores.sway = { sha256, linkGapMm, bodyMaxMm, firstBoundsMm, sampleCount, support }
    }
  }
}
console.log(JSON.stringify(scores, null, 2))
