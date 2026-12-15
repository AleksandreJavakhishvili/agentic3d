import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

// A complete, isolated task per file. Never print instructions or tool payloads.
export async function usage(file, { timing = false } = {}) {
  let start, end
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
      turns++
      start = Date.parse(timestamp)
    }
    if (p.type === 'task_complete') {
      completed++
      end = Date.parse(timestamp)
    }
    if (p.type === 'token_count' && p.info?.total_token_usage) {
      total = p.info.total_token_usage
      records++
    }
  }
  if (!total || turns !== 1 || completed !== 1 || models.size !== 1)
    throw Error('Expected one complete single-model task with usage counters')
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
  if (total.cache_write_input_tokens) throw Error('Cache write pricing requires a separate rate')
  if (timing && !(end >= start)) throw Error('Missing or out-of-order task timestamps')
  return {
    ...(timing ? { elapsedMs: end - start } : {}),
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
