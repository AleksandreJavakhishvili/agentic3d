// Use only isolated single-task logs. Never publish the raw logs.
import { usage, scenarios } from '../../tools/agent-cost.mjs'
const args = process.argv.slice(2)
if (![4, 7].includes(args.length))
  throw Error(
    'Pass A3D first, Blender first, A3D edit, Blender edit logs followed by optional three rates',
  )
const rates = args.length === 7 ? args.slice(4).map(Number) : [1, 0.1, 5]
const rows = await Promise.all(args.slice(0, 4).map((file) => usage(file, { timing: true })))
if (new Set(rows.map((r) => r.model)).size !== 1) throw Error('Artist model mismatch')
const sum = (a, b) =>
  Object.fromEntries(Object.entries(a).map(([k, v]) => [k, typeof v === 'number' ? v + b[k] : v]))
function phase(agentic3d, blender) {
  return { agentic3d, blender, costs: scenarios([agentic3d, blender], rates) }
}
const [a, b, c, d] = rows
console.log(
  JSON.stringify(
    { rates, first: phase(a, b), revision: phase(c, d), combined: phase(sum(a, c), sum(b, d)) },
    null,
    2,
  ),
)
