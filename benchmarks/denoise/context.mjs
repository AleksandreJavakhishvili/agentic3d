import { mkdirSync, mkdtempSync, rmSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { example } from './guided-helpers.mjs'
import { run } from '../native-cli.mjs'
import assert from 'node:assert/strict'

const output = process.argv[2]
mkdirSync(output, { recursive: true })
const trials = []
const deliver = {
  width: 256,
  height: 192,
  samples: 8,
  sampler: 'split',
  denoise: 'guided',
  sampleSeed: 1,
}
for (const [name, id, color] of [
  ['openwork', 'star7Seat', '#adcaff'],
  ['openwork', 'star3', '#ff95a4'],
  ['assembly', 'stem', '#b9a076'],
  ['openwork', null, null],
]) {
  const home = mkdtempSync(join(tmpdir(), 'context-'))
  try {
    const scene = example(name)
    run(home, 'replace', { base: 1, label: 'Original', scene, deliver })
    const key = id ?? 'control'
    if (id)
      run(home, 'edit', {
        base: 2,
        label: 'Revised',
        changes: { parts: { [id]: { material: { copyAs: 'special', color } } } },
        deliver,
      })
    else run(home, 'replace', { base: 2, label: 'Duplicate', scene, deliver })
    const { sceneDiff } = run(home, 'inspect', { compareTo: 2 })
    assert.equal(sceneDiff.complete, true)
    if (id) {
      assert.deepEqual(sceneDiff.fields, {
        ['/parts/' + id + '/material']: [scene.parts[id].material, 'special'],
      })
      assert.equal(sceneDiff.newDefinitions[0].fields['/color'][1], color)
    } else assert.deepEqual(sceneDiff, { complete: true, fields: {}, newDefinitions: [] })
    writeFileSync(join(output, key + '.json'), JSON.stringify(sceneDiff) + '\n')
    let full
    for (const options of [{ layout: 'full' }, { layout: 'both', detailSamples: 16 }]) {
      const start = performance.now()
      const result = run(home, 'renders', { compareTo: 2, ...options })
      const elapsedMs = performance.now() - start
      assert.deepEqual(result.sceneDiff, sceneDiff)
      const pixels = PNG.sync.read(readFileSync(result.png))
      assert.equal(result.changedPixels === 0, !id)
      assert.equal(pixels.width, 512)
      assert.equal(pixels.height, full ? 448 : 192)
      if (full) assert.deepEqual(pixels.data.subarray(0, full.length), full)
      else full = pixels.data
      copyFileSync(result.png, join(output, key + '-' + options.layout + '.png'))
      trials.push({ key, ...options, changedPixels: result.changedPixels, elapsedMs })
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
writeFileSync(join(output, 'timing.json'), JSON.stringify(trials, null, 2) + '\n')
