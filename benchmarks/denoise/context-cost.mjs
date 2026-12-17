// Account for complete sessions and verify which images actually reached each reviewer.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { usage } from '../../tools/agent-cost.mjs'
const [dir, ...logs] = process.argv.slice(2)
assert.equal(new Set(logs).size, 6)
assert.equal(logs.length, 6)
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const rows = []
for (const [i, log] of logs.entries()) {
  const layout = ['full', 'both', 'both', 'full', 'full', 'full'][i]
  const order = ['star7Seat', 'stem', 'control', 'star3']
  if ([2, 3, 5].includes(i)) order.reverse()
  const expected = order.map((key) => digest(readFileSync(join(dir, key + '-' + layout + '.png'))))
  const records = order.map((key) => readFileSync(join(dir, key + '.json'), 'utf8').trim()).join('\n')
  let included = false
  const viewed = []
  const efforts = new Set()
  for (const line of readFileSync(log, 'utf8').trim().split('\n')) {
    const { type, payload } = JSON.parse(line)
    if (type === 'response_item' && payload.type === 'message' && payload.role === 'user') {
      included ||= payload.content.some((item) => item.text?.includes(records))
    }
    if (type === 'turn_context') efforts.add(payload.effort)
    if (type !== 'response_item' || !Array.isArray(payload.output)) continue
    for (const item of payload.output)
      if (item.type === 'input_image')
        viewed.push(digest(Buffer.from(item.image_url.split(',')[1], 'base64')))
  }
  assert.equal(included, i >= 4)
  assert.deepEqual([...efforts], ['medium'])
  assert.deepEqual(new Set(viewed), new Set(expected))
  rows.push({
    layout,
    sceneDiff: included,
    order,
    effort: 'medium',
    views: viewed.length,
    hashes: expected,
    ...(await usage(log, { timing: true, reasoning: true })),
  })
}
assert.equal(new Set(rows.map((r) => r.model)).size, 1)
console.log(JSON.stringify(rows, null, 2))
