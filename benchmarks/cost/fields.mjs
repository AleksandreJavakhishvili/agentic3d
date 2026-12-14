// Read the same fields and change exposure once, with and without projections.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { withMcp, cwd } from './client.mjs'

const cases = {
  ring: 'examples/allegra.json',
  character: 'benchmarks/pip/round6/agentic3d/scene.json',
  tea: 'examples/subdivision.json',
}
async function run(scene, selected) {
  return withMcp([], async (client) => {
    const messages = []
    async function call(name, args) {
      const request = { name, arguments: args }
      const reply = await client.callTool(request)
      if (reply.isError) throw Error(JSON.stringify(reply.content))
      if (name !== 'replace') messages.push(JSON.stringify(request), JSON.stringify(reply))
      return JSON.parse(reply.content[0].text)
    }
    const initial = await call('replace', { base: 1, label: 'Fixture', scene, select: [] })
    const selection = selected ? { select: ['/exposure'] } : {}
    const exposure = (result) => (selected ? result.fields['/exposure'].value : result.scene.exposure)
    const before = await call('inspect', selection)
    assert.equal(initial.revision, before.revision)
    assert.equal(exposure(before), scene.exposure)
    const after = await call('edit', {
      base: before.revision,
      label: 'Lighten',
      changes: { exposure: exposure(before) + 0.25 },
      ...selection,
    })
    assert.equal(after.revision, before.revision + 1)
    assert.equal(exposure(after), scene.exposure + 0.25)
    return messages
  })
}
const results = {}
for (const [key, path] of Object.entries(cases)) {
  const scene = JSON.parse(readFileSync(join(cwd, path), 'utf8'))
  results[key + 'Full'] = await run(scene, false)
  results[key + 'Selected'] = await run(scene, true)
}
console.log(JSON.stringify(results))
