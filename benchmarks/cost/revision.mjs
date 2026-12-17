// Measure an agent revising an existing project, including delivery and undo.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cwd, recordCalls, withMcp } from './client.mjs'
import { loadGlb } from '../../tools/load-verified-glb.mjs'

const bin = join(
  cwd,
  'native-agent/target/release',
  process.platform === 'win32' ? 'agentic3d.exe' : 'agentic3d',
)
const example = (name) => JSON.parse(readFileSync(join(cwd, 'examples', name + '.json')))
// Start with a part ID or material kind, without access to the fixture.
async function discover(call, target, search) {
  const { part, kind } = target
  if (search || kind) {
    const result = await call('inspect', search ? { find: part ?? kind } : { select: ['/materials'] })
    const materials = search ? result.materials : result.fields['/materials'].value
    const matches = part
      ? [result.parts[part].material]
      : Object.keys(materials).filter((key) => materials[key].kind === kind)
    assert.equal(matches.length, 1)
    const material = matches[0]
    return { material, revision: result.revision, color: materials[material].color }
  }
  const pointer = '/parts/' + part + '/material'
  const result = await call('inspect', { select: [pointer] })
  const material = result.fields[pointer].value
  const path = colorPath(material)
  const detail = await call('inspect', { revision: result.revision, select: [path] })
  return { material, revision: detail.revision, color: detail.fields[path].value }
}

const colorPath = (material) => '/materials/' + material + '/color'
async function revise(name, expected, color, mode, target) {
  const scene = example(name)
  const tools = ['replace', 'inspect', 'edit', 'export_glb', 'restore']
  if (scene.game) tools.push('replay_game')
  const scoped = mode.startsWith('Scoped')
  const indexed = mode.endsWith('Index')
  const compact = mode.endsWith('Compact')
  return withMcp(
    ['mcp', ...(indexed ? ['--index'] : compact ? ['--compact'] : []), ...(scoped ? tools : [])],
    async (client) => {
      const listing = await client.listTools()
      if (indexed) {
        assert.deepEqual(
          listing.tools.map((t) => t.name),
          ['invoke', 'describe'],
        )
        const names = listing.tools[0].inputSchema.properties.tool.enum
        if (scoped) assert.deepEqual([...names].sort(), [...tools].sort())
        for (const name of tools) assert.ok(names.includes(name))
      } else if (scoped)
        assert.deepEqual(
          listing.tools.map((t) => t.name).sort(),
          [...tools, ...(compact ? ['describe'] : [])].sort(),
        )
      const details = recordCalls(client)
      if (compact || indexed) {
        const changes = await details.call('describe', { tool: 'edit', argument: 'changes' })
        assert.equal(changes.properties.materials.type, 'object')
        if (scene.game) {
          const inputs = await details.call('describe', { tool: 'replay_game', argument: 'inputs' })
          assert.ok(inputs.items.required.includes('ticks'))
        }
      }
      const { call, messages } = recordCalls(client, { indexed })
      const initial = await call('replace', { base: 1, label: scene.name, scene, select: [] })
      const lookup =
        target && (await discover(call, target, scoped || compact || indexed || mode === 'Find'))
      const material = lookup ? lookup.material : expected
      assert.equal(material, expected)
      const path = colorPath(material)
      const projection = mode === 'Full' ? {} : { select: [path] }
      const value = (result) =>
        mode === 'Full' ? result.scene.materials[material].color : result.fields[path].value
      const before = lookup || (await call('inspect', projection))
      const original = lookup ? lookup.color : value(before)
      assert.equal(before.revision, initial.revision)
      assert.equal(original, scene.materials[material].color)
      assert.notEqual(original, color)
      const edited = await call('edit', {
        base: before.revision,
        label: 'Recolor',
        changes: { materials: { [material]: { color } } },
        ...projection,
      })
      assert.equal(value(edited), color)
      const { asset } = await call('export_glb', { revision: edited.revision })
      const glb = await loadGlb(asset)
      let editedMeshes = 0
      glb.scene.traverse((node) => {
        if (node.isMesh && node.material.name === material) {
          assert.equal('#' + node.material.color.getHexString(), color)
          editedMeshes++
        }
      })
      assert.ok(editedMeshes > 0, material)
      if (scene.game) {
        const replay = await call('replay_game', {
          revision: edited.revision,
          inputs: example('replays/' + name).inputs,
        })
        assert.equal(replay.status, 'won')
      }
      const restored = await call('restore', {
        base: edited.revision,
        revision: initial.revision,
        label: 'Undo',
        ...projection,
      })
      assert.equal(value(restored), original)
      assert.equal(restored.revision, edited.revision + 1)
      return {
        listing: JSON.stringify(listing),
        details: details.messages,
        digest: createHash('sha256').update(readFileSync(asset)).digest('hex'),
        messages: messages.map((m) => m.replaceAll(asset, 'output.glb')),
      }
    },
    bin,
  )
}

const report = {}
for (const [name, material, color, target] of [
  ['allegra', 'stone', '#c5e5ff', { kind: 'glass' }],
  ['beacon-steps', 'coral', '#ff9a44', { part: 'hood' }],
  ['porter', 'cargo', '#db524e', { part: 'crate' }],
]) {
  let digest
  for (const mode of [
    'Full',
    'Selected',
    'Lookup',
    'Find',
    'Scoped',
    'Compact',
    'ScopedCompact',
    'Index',
    'ScopedIndex',
  ]) {
    const discoverFirst = !['Full', 'Selected'].includes(mode)
    const result = await revise(name, material, color, mode, discoverFirst ? target : undefined)
    digest ??= result.digest
    assert.equal(result.digest, digest)
    const indexed = mode.endsWith('Index')
    const compareListing = mode.startsWith('Scoped') || mode === 'Compact' || indexed
    if (compareListing) {
      const direct = result.messages.map((line, i) => {
        if (!indexed || i % 2) return line
        const { tool, args } = JSON.parse(line).arguments
        return JSON.stringify({ name: tool, arguments: args })
      })
      assert.deepEqual(direct, report[name + 'Find'])
    } else {
      report[name + mode] = result.messages
    }
    if (compareListing || mode === 'Find') {
      report[name + mode + 'WithListing'] = [
        JSON.stringify({ method: 'tools/list' }),
        result.listing,
        ...result.details,
        ...result.messages,
      ]
    }
  }
}
console.log(JSON.stringify(report))
