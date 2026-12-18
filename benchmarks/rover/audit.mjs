// Apply the same delivery gates to both engines, including incomplete sessions.
import { readFileSync } from 'node:fs'
const rows = JSON.parse(readFileSync(process.argv[2] ?? new URL('results.json', import.meta.url)))
const [a = 'agentic3d', b = 'blender'] = process.argv.slice(3)
if (rows.length !== 4 || a === b || rows.map((r) => r.engine).join() !== [a, b, b, a].join())
  throw Error('Expected two counterbalanced pairs')
if (new Set(rows.map((r) => r.model)).size !== 1) throw Error('Mixed models')
for (const r of rows) {
  const failures = []
  for (const stage of ['first', 'revised']) {
    const s = r[stage]
    for (const check of ['correctSize', 'nonempty', 'source', 'glb', 'finalSeen', 'onTime'])
      if (!s[check]) failures.push(stage + '.' + check)
    if (s.errors !== 0 || !(s.meshes > 0)) failures.push(stage + '.geometry')
  }
  if (r.retainedTriangleStreams !== r.first.meshes) failures.push('changed geometry')
  if (r.first.png === r.revised.png) failures.push('unchanged image')
  console.log(r.engine, r.elapsedMs, r.total, failures.length ? failures : 'passed')
  if (failures.length) process.exitCode = 1
}
