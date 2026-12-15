import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { withMcp, recordCalls } from './client.mjs'

const results = await withMcp(['--compact', '--tools', 'optimize_lighting'], async (client) => {
  const options = {
    strategy: 'studio',
    width: 96,
    height: 64,
    samples: 4,
    backend: 'cpu',
    budget: 8,
    verify: { width: 192, height: 128, samples: 8, alternatives: 2 },
  }
  const full = recordCalls(client)
  const a = await full.call('optimize_lighting', options)
  const compact = recordCalls(client)
  const b = await compact.call('optimize_lighting', { ...options, winnerOnly: true })
  assert.equal(b.verified, a.verification.candidates.length)
  assert.equal(b.previews, a.candidates.length)
  for (const k of ['revision', 'score', 'changes', 'metrics', 'backend', 'nativeTraces'])
    assert.deepEqual(b[k], a[k])
  assert.deepEqual(readFileSync(b.png), readFileSync(a.png))
  assert.ok(!('candidates' in b))
  return { full: full.messages, winner: compact.messages }
})
console.log(JSON.stringify(results))
