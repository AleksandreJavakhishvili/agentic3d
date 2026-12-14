import usage from './usage.json' with { type: 'json' }
import { scenarios } from '../../tools/agent-cost.mjs'
const rates = process.argv.slice(2).map(Number)
for (const [round, records] of Object.entries(usage)) {
  const costs = rates.length && scenarios(Object.values(records), rates)
  const report = Object.entries(records).map(([engine, u], i) => ({
    round,
    engine,
    ...u,
    ...(costs ? { cost: costs.observed[i], matched: costs.matched[i], cold: costs.cold[i] } : {}),
  }))
  console.table(report)
}
