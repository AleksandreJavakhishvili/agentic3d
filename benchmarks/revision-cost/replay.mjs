// From studio: node benchmarks/revision-cost/replay.mjs
// Count only the revision call. Setup, inspection, validation and undo are controls.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import validator from 'gltf-validator'
import { PNG } from 'pngjs'
import { binary, run } from '../native-cli.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const binarySha256 = sha256(readFileSync(binary))
const options = {
  select: [],
  deliver: { width: 512, height: 512, samples: 32, sampler: 'paired', denoise: 'studio' },
}

// These pairs add definitions and parts and change one existing material reference.
// Keep new entries whole and send only changed fields on existing parts.
function changesFor(first, revised) {
  const changes = {}
  for (const group of ['materials', 'shapes', 'parts']) {
    for (const [name, value] of Object.entries(revised[group])) {
      const original = first[group][name]
      if (isDeepStrictEqual(original, value)) continue
      if (original) {
        assert.equal(group, 'parts')
        assert.deepEqual({ ...original, material: value.material }, value)
      }
      changes[group] ??= {}
      changes[group][name] = original ? { material: value.material } : value
    }
  }
  return changes
}

async function verify(home, receipt, revision, expected) {
  assert.equal(receipt.revision, revision)
  assert.deepEqual(receipt.fields, {})
  assert.ok(!('scene' in receipt))
  assert.equal(receipt.verifiedSha256, true)
  const manifest = JSON.parse(readFileSync(receipt.manifest))
  assert.equal(manifest.revision, revision)
  for (const [key, value] of Object.entries({ backend: 'cpu', ...options.deliver }))
    assert.equal(manifest.request[key], value)

  function read(name) {
    const bytes = readFileSync(join(dirname(receipt.manifest), name))
    assert.equal(sha256(bytes), manifest.sha256[name], name)
    return bytes
  }
  const png = read('render.png')
  const glb = read('model.glb')
  assert.equal(sha256(png), expected.png, 'Archived PNG')
  assert.equal(sha256(glb), expected.glb, 'Archived GLB')
  const { width, height, data } = PNG.sync.read(png)
  assert.deepEqual([width, height], [512, 512])
  assert.ok(new Set(data).size > 16)
  const { issues } = await validator.validateBytes(glb)
  assert.deepEqual([issues.numErrors, issues.numWarnings], [0, 0])

  const current = run(home, 'inspect', {})
  assert.equal(current.revision, revision)
  assert.deepEqual(current.scene, JSON.parse(read('scene.json')))
  return current.scene
}

// Match native-cli's stdin serialization and compact the actual returned receipt.
// Manifest paths and render IDs count in full, so receipt sizes can vary by run.
const bytes = (value) => Buffer.byteLength(JSON.stringify(value))
async function replay(tool, payload, first, trial) {
  const home = mkdtempSync(join(here, '.run-'))
  try {
    const start = run(home, 'replace', { base: 1, label: 'first', scene: first, ...options })
    const initial = await verify(home, start, 2, trial.first)
    const request = { base: start.revision, label: 'revised', ...options, ...payload }
    const receipt = run(home, tool, request)
    const final = await verify(home, receipt, 3, trial.revised)
    const undo = run(home, 'restore', {
      base: receipt.revision,
      revision: start.revision,
      label: 'Undo',
      ...options,
    })
    assert.deepEqual(await verify(home, undo, 4, trial.first), initial)
    return { final, requestBytes: bytes(request), receiptBytes: bytes(receipt) }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

const cases = []
for (const [suite, engine, index] of [
  ['camera', 'agentic3d', 2],
  ['radio', 'direct', 1],
  ['radio', 'direct', 2],
  ['radio', 'client', 1],
  ['radio', 'client', 2],
]) {
  const fixture = suite + '/' + engine + '-' + index
  const records = JSON.parse(readFileSync(join(here, '..', suite, 'results.json')))
  const trial = records.filter((row) => row.engine === engine)[index - 1]
  const [first, revised] = ['first', 'revised'].map((stage) => {
    const source = readFileSync(join(here, '..', fixture, stage + '.json'))
    assert.equal(sha256(source), trial[stage].source)
    return JSON.parse(source)
  })
  const changes = changesFor(first, revised)
  const { final, ...replace } = await replay('replace', { scene: revised }, first, trial)
  const { final: edited, ...edit } = await replay('edit', { changes }, first, trial)
  // Compare native snapshots since the CLI normalizes procedural asset names.
  assert.deepEqual(edited, final, fixture)
  cases.push({ fixture, replace, edit })
  console.log(fixture, replace, edit)
}

function totals(tool) {
  const sum = (key) => cases.reduce((total, row) => total + row[tool][key], 0)
  const requestBytes = sum('requestBytes')
  const receiptBytes = sum('receiptBytes')
  return { requestBytes, receiptBytes, totalBytes: requestBytes + receiptBytes }
}

assert.equal(sha256(readFileSync(binary)), binarySha256, 'Release binary changed during replay')
const results = {
  binarySha256,
  revision: { base: 2, label: 'revised', ...options },
  verified: { equalFinalScenes: true, archivedPngAndGlb: true, restoredSceneAndAssets: true },
  cases,
  totals: { replace: totals('replace'), edit: totals('edit') },
}
writeFileSync(join(here, 'results.json'), JSON.stringify(results, null, 2) + '\n')
console.log(results.totals)
