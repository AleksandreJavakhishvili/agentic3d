import { home } from './isolated.js'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
test('agent accounting reads cumulative counters once and prices cache hits separately', async () => {
  const { usage, estimate } = await import(new URL('../tools/agent-cost.mjs', import.meta.url).href)
  const path = join(home, 'usage.jsonl')
  const count = (input: number) => ({
    type: 'token_count',
    info: {
      total_token_usage: {
        input_tokens: input,
        cached_input_tokens: 3,
        output_tokens: 4,
        total_tokens: input + 4,
        reasoning_output_tokens: 2,
      },
    },
  })
  const lines = [
    { type: 'turn_context', payload: { model: 'test' } },
    ...[{ type: 'task_started' }, count(5), count(10), { type: 'task_complete' }].map((payload) => ({
      type: 'event_msg',
      payload,
    })),
  ]
  const save = () => writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n'))
  save()
  const row = await usage(path)
  assert.equal(row.total, 14)
  assert.equal(row.uncached, 7)
  assert.equal(estimate(row, [1, 0.5, 5]), 28.5 / 1e6)
  assert.throws(() => estimate(row, [1, -1, 2]), /rates/)
  await assert.rejects(usage(path, { timing: true }), /timestamps/)
  Object.assign(lines[1], { timestamp: '2026-12-15T14:49:55.148Z' })
  Object.assign(lines.at(-1)!, { timestamp: '2026-12-15T15:00:20.361Z' })
  save()
  assert.equal((await usage(path, { timing: true })).elapsedMs, 625213)
  lines.push(
    Object.assign(
      { type: 'event_msg', payload: { type: 'task_started' } },
      { timestamp: '2026-12-15T16:00:00.000Z' },
    ),
    { type: 'event_msg', payload: count(30) },
    Object.assign(
      { type: 'event_msg', payload: { type: 'task_complete' } },
      { timestamp: '2026-12-15T16:00:02.000Z' },
    ),
  )
  save()
  await assert.rejects(usage(path), /complete/)
  const pair = await usage(path, { timing: true, expectedTurns: 2 })
  assert.deepEqual(pair.turnMs, [625213, 2000])
  assert.equal(pair.elapsedMs, 627213)
  assert.equal(pair.total, 34)
  assert.deepEqual((await usage(path, { expectedTurns: 2, perTurn: true })).turnTokens, [14, 20])
  lines.splice(-2, 1, { type: 'event_msg', payload: count(1) })
  save()
  await assert.rejects(usage(path, { expectedTurns: 2, perTurn: true }), /cumulative turn/)
  lines.splice(-2, 1)
  save()
  await assert.rejects(usage(path, { expectedTurns: 2 }), /Missing usage/)
  lines.pop()
  save()
  await assert.rejects(usage(path), /complete/)
})

test('matched cache pricing isolates token volume from different hit rates', async () => {
  const { scenarios } = await import(new URL('../tools/agent-cost.mjs', import.meta.url).href)
  const rows = [0, 100].map((cached) => ({ input: 100, cached, uncached: 100 - cached, output: 5 }))
  assert.deepEqual(scenarios(rows, [1, 0, 2]), {
    observed: [110 / 1e6, 10 / 1e6],
    share: 0.5,
    matched: [60 / 1e6, 60 / 1e6],
    cold: [110 / 1e6, 110 / 1e6],
  })
})

test('project accounting keeps every attempt and rejects incomplete measurements', async () => {
  const { totalUsage } = await import(new URL('../tools/agent-cost.mjs', import.meta.url).href)
  const row = {
    model: 'artist',
    elapsedMs: 100,
    calls: 2,
    input: 40,
    cached: 10,
    uncached: 30,
    output: 7,
    total: 47,
  }
  assert.deepEqual(totalUsage([row, row]), {
    elapsedMs: 200,
    calls: 4,
    input: 80,
    cached: 20,
    uncached: 60,
    output: 14,
    total: 94,
  })
  for (const bad of [
    { model: 'other' },
    { elapsedMs: undefined },
    { calls: -1 },
    { total: 99 },
    { cached: 21 },
  ])
    assert.throws(() => totalUsage([row, { ...row, ...bad }]))
})
