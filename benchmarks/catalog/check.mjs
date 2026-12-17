import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { usage } from '../../tools/agent-cost.mjs'
import { loadGlb } from '../../tools/load-verified-glb.mjs'
import { brief, order, draft, isRepair, isPendant } from './setup.mjs'
import { run } from '../native-cli.mjs'

const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
function only(home, dir, file) {
  const root = join(home, dir)
  const entries = readdirSync(root)
  assert.equal(entries.length, 1)
  return join(root, entries[0], file)
}

function vertices(model, id) {
  return model.scene.getObjectByName(id).geometry.attributes.position.array
}

async function verify(home, fused, stage = 0) {
  const review = mode === 'review'
  const [width, height, samples] = review ? [640, 480, 8] : [320, 240, 4]
  const { fixture, part, shared, newId, color } = await brief(mode)
  const cold = mode === 'library'
  const revision = isRepair(mode) ? 4 : cold ? 2 : 3 + stage
  const bundle = (file) => {
    if (!review) return only(home, 'renders', file)
    const root = join(home, 'renders')
    const entries = readdirSync(root)
    assert.equal(entries.length, 2)
    const matches = entries.filter(
      (id) => JSON.parse(readFileSync(join(root, id, 'delivery.json'))).revision === revision,
    )
    assert.equal(matches.length, 1)
    return join(root, matches[0], file)
  }
  if (stage) fixture.materials.gold.color = '#e99478'
  const original = run(home, 'inspect', { revision: revision - 1 }).scene
  const expected = structuredClone(fixture)
  if (isRepair(mode)) {
    assert.deepEqual(run(home, 'inspect', { revision: 2 }).scene, fixture)
    assert.deepEqual(original, draft(fixture, mode))
    if (isPendant(mode)) {
      expected.materials[newId] = { ...fixture.materials.ice, color }
      expected.parts[part].material = newId
      expected.camera.span = 43
    } else {
      expected.materials.enamel = { ...fixture.materials.blue, color: '#338773', roughness: 0.19 }
      expected.parts.payload.material = 'enamel'
      expected.animation.tracks[0].keys[1].value[0] = 23
      assert.equal(run(home, 'sample', { revision, time: 2 }).parts.sled.position[0], 23)
    }
  } else if (cold) {
    assert.equal(readFileSync(join(home, 'Lamp.json'), 'utf8'), JSON.stringify(fixture))
    expected.materials[fixture.parts[part].material].color = color
  } else {
    assert.deepEqual(original, fixture)
    if (review || mode === 'shape') {
      if (review && !stage) expected.materials.gold.color = '#e99478'
      else {
        if (review) {
          expected.materials.platinum = { ...fixture.materials.gold, color: '#e7efff', roughness: 0.09 }
          expected.parts[part].material = 'platinum'
        }
        expected.shapes[newId] = { ...fixture.shapes[fixture.parts[part].asset], bevel: 0.18 }
        expected.parts[part].asset = newId
      }
    } else {
      expected.materials[newId] = { ...fixture.materials[fixture.parts[part].material], color }
      expected.parts[part].material = newId
    }
  }
  const current = run(home, 'inspect', review && !stage ? { revision } : {})
  assert.equal(current.revision, revision)
  assert.deepEqual(current.scene, expected)
  const asset = fused ? bundle('model.glb') : only(home, 'exports', 'model.glb')
  if (fused) {
    assert.deepEqual(JSON.parse(readFileSync(bundle('scene.json'))), expected)
    const manifest = JSON.parse(readFileSync(bundle('delivery.json')))
    assert.equal(manifest.revision, revision)
    for (const file of ['scene.json', 'render.png', 'model.glb']) {
      assert.equal(manifest.sha256[file], digest(bundle(file)))
    }
  }
  const png = bundle('render.png')
  const shot = JSON.parse(readFileSync(bundle('shot.json')))
  assert.equal(shot.revision, revision)
  assert.equal(shot.samples, samples)
  assert.deepEqual(shot.scene, expected)
  const image = PNG.sync.read(readFileSync(png))
  assert.deepEqual([image.width, image.height], [width, height])
  const glb = await loadGlb(asset)
  if (isPendant(mode)) {
    assert.equal(glb.scene.getObjectByName('star7Seat').material.name, 'gold')
  } else if (isRepair(mode)) {
    const cap = glb.scene.getObjectByName('cap')
    assert.equal(cap.material.name, 'alloy')
    assert.deepEqual(cap.position.toArray(), [-8, 0, 25])
  }
  for (const id of [part, shared]) {
    const part = glb.scene.getObjectByName(id)
    const material = expected.parts[id].material
    assert.equal(part.material.name, material)
    if (mode === 'glass' || isPendant(mode)) {
      assert.equal(part.material.ior, expected.materials[material].ior)
      assert.equal(part.material.transmission, 1)
    }
    assert.equal('#' + part.material.color.getHexString(), expected.materials[material].color)
  }
  // Use a private copy to check regeneration and undo without changing the delivery.
  const temp = mkdtempSync(join(tmpdir(), 'catalog-check-'))
  try {
    cpSync(join(home, 'studio.sqlite'), join(temp, 'studio.sqlite'))
    if (isPendant(mode)) {
      const reference = await loadGlb(run(temp, 'export_glb', { revision: 2 }).asset)
      if (mode === 'batch') {
        const seats = Object.keys(fixture.parts).filter((id) => fixture.parts[id].asset === 'seat')
        assert.equal(seats.length, 12)
        for (const id of seats) {
          const shift = original.parts[id].position[2] - fixture.parts[id].position[2]
          assert.ok(Math.abs(shift - 0.2) < 1e-8, id)
        }
      }
      reference.scene.updateMatrixWorld(true)
      glb.scene.updateMatrixWorld(true)
      for (const id of Object.keys(fixture.parts)) {
        assert.deepEqual(
          glb.scene.getObjectByName(id).matrixWorld.elements,
          reference.scene.getObjectByName(id).matrixWorld.elements,
          id,
        )
        assert.deepEqual(vertices(glb, id), vertices(reference, id), id)
      }
    }
    if (mode === 'shape' || stage) {
      const before = await loadGlb(run(temp, 'export_glb', { revision: revision - 1 }).asset)
      const originalSeat = fixture.parts[part].asset
      const seats = Object.keys(fixture.parts).filter((id) => fixture.parts[id].asset === originalSeat)
      assert.equal(seats.length, 12)
      for (const id of seats) {
        if (id === part) assert.notDeepEqual(vertices(glb, id), vertices(before, id))
        else assert.deepEqual(vertices(glb, id), vertices(before, id))
      }
    }
    assert.equal(digest(run(temp, 'export_glb', { revision }).asset), digest(asset))
    assert.equal(digest(run(temp, 'render', { revision, width, height, samples }).png), digest(png))
    if (!review || stage)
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
const mode = [
  '--batch',
  '--pendant',
  '--missing',
  '--repair',
  '--review',
  '--shape',
  '--library',
  '--delivery',
  '--index',
  '--compact',
  '--finish',
  '--glass',
].includes(args[0])
  ? args.shift().slice(2)
  : 'scoped'
assert.equal(args.length, 8)
const rows = []
for (const catalog of order(mode)) {
  const [home, log] = args.splice(0, 2)
  const data = await usage(log, { timing: true, expectedTurns: mode === 'review' ? 2 : 1 })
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
    const flexible = isRepair(mode) || mode === 'shape'
    const writes = commands.filter((c) => c === 'edit 0' || c === 'replace 0' || c === 'restore 0')
    if (mode === 'review') {
      const turns = []
      for (const { type, payload } of events) {
        if (type === 'event_msg' && payload.type === 'task_started') turns.push({ images: [] })
        if (type !== 'response_item') continue
        if (!Array.isArray(payload.output)) continue
        for (const item of payload.output)
          if (item.type === 'input_image') {
            turns.at(-1).images.push(
              createHash('sha256')
                .update(Buffer.from(item.image_url.split(',')[1], 'base64'))
                .digest('hex'),
            )
          }
      }
      row.reviewed = turns.map((t) => t.images.length)
      row.writes = writes.map((c) => c.split(' ')[0])
      assert.equal(writes.length, 2)
      const split = Number(readFileSync(join(home, 'first-count'), 'utf8'))
      row.turnInvocations = [split, commands.length - split]
      assert.ok(row.turnInvocations.every((n) => Number.isInteger(n) && n > 0 && n <= 10))
      assert.ok(data.turnMs.every((ms) => ms <= 180000))
      row.artifacts = []
      for (const [i, turn] of turns.entries()) {
        const files = await verify(home, true, i)
        assert.ok(turn.images.includes(files.png), 'Delivered image missing from turn')
        row.artifacts.push(files)
      }
    } else {
      if (flexible) row.write = writes[0]?.split(' ')[0] ?? null
      const fused =
        writes.length === 1 &&
        (flexible || ['delivery', 'library'].includes(mode)) &&
        !commands.includes('render 0')
      if (isRepair(mode)) assert.ok(fused, 'Expected editable bundle')
      if (mode === 'delivery' || mode === 'shape') {
        row.fused = fused
        row.redundantExport = fused && commands.includes('export_glb 0')
      }
      assert.equal(writes.length, 1, 'Expected exactly one successful save')
      assert.equal(commands.filter((c) => c === 'render 0').length, fused ? 0 : 1)
      if (!flexible) assert.equal(writes[0], mode === 'library' ? 'replace 0' : 'edit 0')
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
      row.artifacts = await verify(home, fused)
      assert.ok(commands.length <= 10 && data.elapsedMs <= 180000)
    }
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
