import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { scenarios, totalUsage } from '../../tools/agent-cost.mjs'
import { verifyTurntable } from './turntable.mjs'

const read = (name) => readFileSync(new URL(name, import.meta.url))
const phases = ['usage', 'revision', 'spin'].map((key) => JSON.parse(read(key + '.json')))
const ids = ['full', 'blender']
const rows = []
assert.equal(
  new Set(phases.flatMap((p) => ids.flatMap((id) => [p[id]].flat().map((row) => row.model)))).size,
  1,
)
for (const id of ids) {
  const audit = await verifyTurntable(
    read('revision-' + id + '/product.glb'),
    read('spin-' + id + '/spin.glb'),
  )
  const totals = totalUsage(phases.flatMap((p) => [p[id]].flat()))
  rows.push({ id, ...totals, audit })
}
const rates = phases[0].rates
console.log(JSON.stringify({ rates, rows, costs: scenarios(rows, rates) }, null, 2))
