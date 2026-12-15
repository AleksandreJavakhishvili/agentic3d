import { usage, scenarios } from '../../tools/agent-cost.mjs'
const args = process.argv.slice(2)
if (![3, 6].includes(args.length))
  throw Error('Pass full, subject, Blender single task logs and optionally three rates')
const rates = args.length === 6 ? args.slice(3).map(Number) : [1, 0.1, 5]
const rows = await Promise.all(args.slice(0, 3).map((file) => usage(file, { timing: true })))
if (new Set(rows.map((r) => r.model)).size !== 1) throw Error('Artist model mismatch')
const [full, subject, blender] = rows
console.log(JSON.stringify({ full, subject, blender, rates, costs: scenarios(rows, rates) }, null, 2))
