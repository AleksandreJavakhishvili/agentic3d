import { parseArgs } from 'node:util'
import { sweep, trajectoryCase } from '../verification/trajectories.js'

const { values } = parseArgs({
  options: {
    seed: { type: 'string', default: '42' },
    start: { type: 'string', default: '0' },
    count: { type: 'string', default: '60' },
    case: { type: 'string' },
    pairs: { type: 'boolean' },
    rapier: { type: 'boolean' },
    strict: { type: 'boolean' },
  },
})
function integer(value: string, min = 0, max = 0xffffffff) {
  const n = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max)
    throw Error('Expected integer in range ' + min + '..' + max)
  return n
}
const seed = integer(values.seed)
const compare = !!values.rapier
if (values.case !== undefined) {
  const index = integer(values.case)
  const fixture = trajectoryCase(seed, index, compare, values.pairs)
  console.log(JSON.stringify({ seed, index, ...fixture }, null, 2))
} else {
  const start = integer(values.start)
  const count = integer(values.count, 1, Math.min(10000, 2 ** 32 - start))
  const report = await sweep(seed, start, count, compare, values.pairs)
  console.log(JSON.stringify(report, null, 2))
  if (report.failures.some((f) => values.strict || f.error)) process.exitCode = 1
}
