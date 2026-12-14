import usage from './usage.json' with { type: 'json' }
import { estimate } from '../../tools/agent-cost.mjs'
const rates = process.argv.slice(2).map(Number)
for (const [round, records] of Object.entries(usage)) {
  const report = Object.entries(records).map(([engine, u]) => ({
    round,
    engine,
    ...u,
    ...(rates.length ? { cost: estimate(u, rates) } : {}),
  }))
  console.table(report)
}
