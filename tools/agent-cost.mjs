import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

// A complete, isolated task per file. Never print instructions or tool payloads.
export async function usage(
  file,
  { timing = false, reasoning = false, perTurn = false, expectedTurns = 1 } = {},
) {
  let start, initialRecords
  const stages = [],
    turnTokens = []
  let previous = 0
  if (!Number.isSafeInteger(expectedTurns) || expectedTurns < 1) throw Error('Invalid turn count')
  const models = new Set()
  let total,
    turns = 0,
    completed = 0,
    calls = 0,
    records = 0
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity })
  for await (const line of lines) {
    if (!line.trim()) continue
    const { type, payload: p, timestamp } = JSON.parse(line)
    if (type === 'turn_context' && p.model) models.add(p.model)
    if (type === 'response_item' && ['function_call', 'custom_tool_call'].includes(p.type)) calls++
    if (type !== 'event_msg') continue
    if (p.type === 'task_started') {
      if (turns !== completed) throw Error('Overlapping tasks')
      initialRecords = records
      turns++
      start = Date.parse(timestamp)
    }
    if (p.type === 'task_complete') {
      if (turns !== completed + 1) throw Error('Unexpected task completion')
      if (expectedTurns > 1 && records === initialRecords) throw Error('Missing usage for a turn')
      if (perTurn) {
        const cumulative = total?.total_tokens
        if (!Number.isSafeInteger(cumulative) || cumulative < previous)
          throw Error('Invalid cumulative turn counters')
        turnTokens.push(cumulative - previous)
        previous = cumulative
      }
      completed++
      const elapsedMs = Date.parse(timestamp) - start
      if (timing && !(elapsedMs >= 0)) throw Error('Missing or out-of-order task timestamps')
      stages.push(elapsedMs)
    }
    if (p.type === 'token_count' && p.info?.total_token_usage) {
      total = p.info.total_token_usage
      records++
    }
  }
  if (!total || turns !== expectedTurns || completed !== expectedTurns || models.size !== 1)
    throw Error('Expected complete single-model tasks with usage counters')
  const {
    input_tokens: input,
    cached_input_tokens: cached,
    output_tokens: output,
    total_tokens: tokens,
  } = total
  if (
    ![input, cached, output, tokens].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    input < cached ||
    input + output !== tokens
  )
    throw Error('Inconsistent token counters')
  if (perTurn && previous !== tokens) throw Error('Usage changed after final turn')
  if (total.cache_write_input_tokens) throw Error('Cache write pricing requires a separate rate')

  return {
    ...(perTurn ? { turnTokens } : {}),
    ...(timing ? { elapsedMs: stages.reduce((a, b) => a + b, 0) } : {}),
    ...(timing && expectedTurns > 1 ? { turnMs: stages } : {}),
    ...(reasoning ? { reasoning: total.reasoning_output_tokens ?? null } : {}),
    model: [...models][0],
    calls,
    records,
    input,
    cached,
    uncached: input - cached,
    output,
    total: tokens,
  }
}
// Sum isolated calls, including rejected deliveries and retries. A task's
// elapsed time includes its own tools. The sum is agent time, not wall time.
export function totalUsage(rows) {
  if (!rows.length || !rows[0].model || rows.some((row) => row.model !== rows[0].model))
    throw Error('Expected a single artist model')
  const fields = ['elapsedMs', 'calls', 'input', 'cached', 'uncached', 'output', 'total']
  const totals = Object.fromEntries(fields.map((key) => [key, 0]))
  for (const row of rows) {
    if (row.input !== row.uncached + row.cached || row.total !== row.input + row.output)
      throw Error('Inconsistent token counters')
    for (const k of fields) {
      if (!Number.isSafeInteger(row[k]) || row[k] < 0 || !Number.isSafeInteger(totals[k] + row[k]))
        throw Error('Invalid counter ' + k)
      totals[k] += row[k]
    }
  }
  return totals
}

export function estimate({ uncached, cached, output }, rates) {
  if (rates.length !== 3 || !rates.every((n) => Number.isFinite(n) && n >= 0))
    throw Error('Expected three nonnegative rates per million tokens')
  return (uncached * rates[0] + cached * rates[1] + output * rates[2]) / 1e6
}
// Hold the token counts fixed while varying the cache discount.
export function scenarios(rows, rates) {
  const observed = rows.map((row) => estimate(row, rates))
  const input = rows.reduce((sum, row) => sum + row.input, 0)
  const share = input ? rows.reduce((sum, row) => sum + row.cached, 0) / input : 0
  const priceAt = (fraction) =>
    rows.map((row) =>
      estimate(
        { uncached: row.input * (1 - fraction), cached: row.input * fraction, output: row.output },
        rates,
      ),
    )
  return { observed, share, matched: priceAt(share), cold: priceAt(0) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, ...rates] = process.argv.slice(2)
  if (!file)
    throw Error(
      'Pass a single-task Codex JSONL file and optionally uncached, cached, output rates per million',
    )
  const result = await usage(file)
  console.log(
    JSON.stringify(
      { ...result, ...(rates.length ? { estimatedCost: estimate(result, rates.map(Number)) } : {}) },
      null,
      2,
    ),
  )
}
