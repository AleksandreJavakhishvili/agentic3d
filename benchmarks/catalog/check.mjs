import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { usage } from '../../tools/agent-cost.mjs'
import { loadGlb } from '../../tools/load-verified-glb.mjs'
import { brief, order } from './setup.mjs'
import { run } from '../native-cli.mjs'

const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
function only(home, dir, file) {
  const root = join(home, dir)
  const entries = readdirSync(root)
  assert.equal(entries.length, 1)
  return join(root, entries[0], file)
}

async function verify(home, fused) {
  const { fixture, part, shared, newId, color } = await brief(mode)
  const cold = mode === 'library'
  const revision = cold ? 2 : 3
  const original = run(home, 'inspect', { revision: revision - 1 }).scene
  const expected = structuredClone(fixture)
  if (cold) {
    assert.equal(readFileSync(join(home, 'Lamp.json'), 'utf8'), JSON.stringify(fixture))
    expected.materials[fixture.parts[part].material].color = color
  } else {
    assert.deepEqual(original, fixture)
    expected.materials[newId] = { ...fixture.materials[fixture.parts[part].material], color }
    expected.parts[part].material = newId
  }
  const current = run(home, 'inspect', {})
  assert.equal(current.revision, revision)
  assert.deepEqual(current.scene, expected)
  const asset = only(home, fused ? 'renders' : 'exports', 'model.glb')
  if (fused) {
    assert.deepEqual(JSON.parse(readFileSync(only(home, 'renders', 'scene.json'))), expected)
    const manifest = JSON.parse(readFileSync(only(home, 'renders', 'delivery.json')))
    assert.equal(manifest.revision, revision)
    for (const file of ['scene.json', 'render.png', 'model.glb']) {
      assert.equal(manifest.sha256[file], digest(only(home, 'renders', file)))
    }
  }
  const png = only(home, 'renders', 'render.png')
  const shot = JSON.parse(readFileSync(only(home, 'renders', 'shot.json')))
  assert.equal(shot.revision, revision)
  assert.equal(shot.samples, 4)
  assert.deepEqual(shot.scene, expected)
  const image = PNG.sync.read(readFileSync(png))
  assert.deepEqual([image.width, image.height], [320, 240])
  const glb = await loadGlb(asset)
  for (const id of [part, shared]) {
    const part = glb.scene.getObjectByName(id)
    const material = expected.parts[id].material
    assert.equal(part.material.name, material)
    if (mode === 'glass') {
      assert.equal(part.material.ior, expected.materials[material].ior)
      assert.equal(part.material.transmission, 1)
    }
    assert.equal('#' + part.material.color.getHexString(), expected.materials[material].color)
  }
  // Use a private copy to check regeneration and undo without changing the delivery.
  const temp = mkdtempSync(join(tmpdir(), 'catalog-check-'))
  try {
    cpSync(join(home, 'studio.sqlite'), join(temp, 'studio.sqlite'))
    assert.equal(digest(run(temp, 'export_glb', { revision }).asset), digest(asset))
    assert.equal(
      digest(run(temp, 'render', { revision, width: 320, height: 240, samples: 4 }).png),
      digest(png),
    )
    assert.deepEqual(
      run(temp, 'restore', { base: revision, revision: revision - 1, label: 'Undo' }).scene,
      original,
    )
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  return { glb: digest(asset), png: digest(png) }
}

const args = process.argv.slice(2)
const mode = ['--library', '--delivery', '--index', '--compact', '--finish', '--glass'].includes(args[0])
  ? args.shift().slice(2)
  : 'scoped'
assert.equal(args.length, 8)
const rows = []
for (const catalog of order(mode)) {
  const [home, log] = args.splice(0, 2)
  const data = await usage(log, { timing: true })
  const events = readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  const contexts = events.filter((e) => e.type === 'turn_context')
  const reasoning = events.findLast(
    (e) => e.type === 'event_msg' && e.payload.type === 'token_count' && e.payload.info,
  )?.payload.info.total_token_usage.reasoning_output_tokens
  const commands = readFileSync(join(home, 'calls'), 'utf8').trim().split('\n')
  const row = {
    catalog,
    ...data,
    effort: contexts[0].payload.effort,
    reasoning,
    invocations: commands.length,
    inspections: commands.filter((c) => c.startsWith('inspect ')).length,
    errors: commands.filter((c) => !c.endsWith(' 0')).length,
  }
  try {
    const wrapper = readFileSync(join(home, 'studio'), 'utf8')
    assert.equal(
      wrapper.includes('set -- help inspect edit export_glb render restore'),
      catalog === 'scoped',
    )
    assert.equal(
      wrapper.includes('set -- help --compact'),
      ['compact', 'baseline', 'copy', 'shell', 'library'].includes(catalog),
    )
    assert.equal(
      wrapper.includes('set -- help --index'),
      ['prior', 'delivery', 'index'].includes(catalog),
    )
    assert.equal(commands[0], 'help 0')
    if (mode === 'library') {
      assert.equal(wrapper.includes('export AGENTIC3D_LIBRARY='), catalog === 'library')
      row.libraryImport = events.some(
        (e) =>
          e.type === 'response_item' &&
          ['custom_tool_call', 'function_call'].includes(e.payload.type) &&
          /library["']?\s*:\s*["']Lamp["']/.test(e.payload.input ?? e.payload.arguments ?? ''),
      )
    }
    const fused = ['delivery', 'library'].includes(mode) && !commands.includes('render 0')
    if (mode === 'delivery') {
      row.fused = fused
      row.redundantExport = fused && commands.includes('export_glb 0')
    }
    assert.equal(commands.filter((c) => c === 'render 0').length, fused ? 0 : 1)
    assert.equal(commands.filter((c) => c === (mode === 'library' ? 'replace 0' : 'edit 0')).length, 1)
    assert.equal(
      commands.filter((c) => c === 'export_glb 0').length,
      fused && !row.redundantExport ? 0 : 1,
    )
    if (row.redundantExport) {
      assert.equal(
        digest(only(home, 'exports', 'model.glb')),
        digest(only(home, 'renders', 'model.glb')),
      )
    }
    assert.ok(commands.length <= 10 && data.elapsedMs <= 180000)
    row.artifacts = await verify(home, fused)
    row.passed = true
  } catch (error) {
    row.passed = false
    console.error(catalog, error.message.substring(0, 400))
    process.exitCode = 1
  }
  rows.push(row)
}
assert.equal(new Set(rows.map((row) => row.model + ' ' + row.effort)).size, 1)
console.log(JSON.stringify(rows, null, 2))
assert.equal(
  new Set(rows.filter((row) => row.passed).map((row) => JSON.stringify(row.artifacts))).size,
  1,
)
