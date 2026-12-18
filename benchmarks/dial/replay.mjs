import { replayRun as run } from '../native-cli.mjs'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const read = (file) => readFileSync(new URL(file, import.meta.url))
const sha = (data) => createHash('sha256').update(data).digest('hex')
const results = JSON.parse(read('results.json'))
let removed = 0,
  before = 0,
  after = 0
for (const [i, row] of results.entries()) {
  const home = mkdtempSync(join(tmpdir(), 'dial-'))
  try {
    for (const [stage, name] of ['first', 'revised'].entries()) {
      const path = './run-' + (i + 1) + '/' + name
      const raw = read(path + '.json')
      const hashes = row.artifacts[stage]
      assert.equal(sha(raw), hashes['scene.json'])
      assert.equal(sha(read(path + '.png')), hashes['render.png'])
      const scene = JSON.parse(raw)
      before += JSON.stringify(scene).length
      for (const part of Object.values(scene.parts)) {
        const shape = scene.shapes[part.asset]
        if (
          part.shape === 'procedural' &&
          shape?.kind === 'roundedBox' &&
          JSON.stringify(shape.size) === JSON.stringify(part.dimensions)
        ) {
          delete part.dimensions
          removed++
        }
      }
      after += JSON.stringify(scene).length
      const receipt = run(home, 'replace', {
        base: stage + 1,
        label: name,
        scene,
        deliver: {
          width: 384,
          height: 384,
          samples: 16,
          sampler: 'paired',
          denoise: process.env.AGENTIC3D_REPLAY ? 'studio' : 'smooth',
        },
      })
      assert.deepEqual(run(home, 'inspect', {}).scene, JSON.parse(raw))
      for (const file of ['render.png', 'model.glb'])
        assert.equal(sha(readFileSync(join(receipt.manifest, '..', file))), hashes[file], file)
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
console.log({ removed, before, after })
