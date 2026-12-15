import { usage, scenarios } from '../../tools/agent-cost.mjs'
const [first, second, ...prices] = process.argv.slice(2)
if (!first || !second) throw Error('Pass the completed Agentic3D and Blender task logs in order')
const rows = await Promise.all([usage(first, { timing: true }), usage(second, { timing: true })])
if (rows[0].model !== rows[1].model) throw Error('Model mismatch')
const rates = prices.length ? prices.map(Number) : [1, 0.1, 5]
const costs = scenarios(rows, rates)
console.log(JSON.stringify({ agentic3d: rows[0], blender: rows[1], rates, costs }, null, 2))
