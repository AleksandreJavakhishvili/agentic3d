// Compare a cold import and color edit with identical scoped tool discovery.
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { binary } from '../native-cli.mjs'
import { cwd, recordCalls, withMcp } from './client.mjs'

const directory = mkdtempSync(join(tmpdir(), 'agentic3d-library-'))
const projects = {
  Assembly: ['examples/assembly.json', 'shell'],
  Lamp: ['benchmarks/lamp/agentic3d/scene.json', 'Petrol_enamel'],
  Revised: ['benchmarks/lamp/agentic3d-edit/scene.json', 'Oxblood_enamel'],
}
const results = {}
try {
  for (const [id, [source]] of Object.entries(projects))
    copyFileSync(join(cwd, source), join(directory, id + '.json'))
  for (const [id, [source, key]] of Object.entries(projects)) {
    const outputs = []
    for (const library of [false, true]) {
      await withMcp(
        ['mcp', '--compact', 'inspect', 'replace', 'export_glb', 'render'],
        async (client) => {
          const { messages, call } = recordCalls(client, { includeSetup: true })
          messages.push(
            JSON.stringify({ method: 'tools/list' }),
            JSON.stringify(await client.listTools()),
          )
          const color = '#496588'
          let scene
          if (library) {
            const { projects } = await call('inspect', { library: true })
            assert.ok(projects.includes(id))
            const path = '/materials/' + key + '/color'
            const { sha256, fields } = await call('inspect', { library: id, select: [path] })
            assert.match(sha256, /^[a-f0-9]{64}$/)
            assert.match(fields[path].value, /^#/)
            scene = { library: id, sha256, changes: { materials: { [key]: { color } } } }
          } else {
            scene = JSON.parse(readFileSync(join(cwd, source)))
            scene.materials[key].color = color
          }
          const { revision } = await call('replace', { base: 1, scene, label: id, select: [] })
          results[id + (library ? 'Library' : 'Inline')] = messages
          const check = recordCalls(client).call
          const saved = (await check('inspect', { revision })).scene
          assert.equal(saved.materials[key].color, color)
          const { asset } = await check('export_glb', { revision })
          const { png } = await check('render', {
            revision,
            width: 192,
            height: 128,
            samples: 4,
            inline: false,
          })
          outputs.push([saved, readFileSync(asset), readFileSync(png)])
        },
        process.env.TEST_NATIVE || binary,
        library ? { AGENTIC3D_LIBRARY: directory } : {},
      )
    }
    assert.deepEqual(...outputs, id + ' output changed')
  }
  console.log(JSON.stringify(results))
} finally {
  rmSync(directory, { recursive: true, force: true })
}
