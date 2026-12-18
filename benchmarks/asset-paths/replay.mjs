// Apply both observed first attempts without agent repair.
import { qualified, deliver } from './fixture.mjs'
import { run } from '../native-cli.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const home = mkdtempSync(join(tmpdir(), 'paths-'))
try {
  const expected = JSON.parse(readFileSync(new URL('trial1.json', import.meta.url)))[0].artifacts
  const scene = structuredClone(qualified)
  scene.materials.Lacquer.color = '#264ac2'
  const first = run(home, 'replace', { base: 1, label: 'Import', scene, deliver })
  const next = run(home, 'edit', {
    base: 2,
    label: 'Finish',
    changes: { 'materials.Mint.color': '#ffcf52' },
    deliver,
  })
  assert.deepEqual(next.verifiedChanges, { '/materials/Mint/color': ['#75ffdb', '#ffcf52'] })
  for (const [i, receipt] of [first, next].entries()) {
    for (const [file, hash] of Object.entries(expected[i])) {
      const data = readFileSync(join(receipt.manifest, '..', file))
      assert.equal(createHash('sha256').update(data).digest('hex'), hash, file)
    }
  }
  run(home, 'restore', { base: 3, label: 'Undo', revision: 2 })
  assert.deepEqual(run(home, 'inspect', {}).scene, run(home, 'inspect', { revision: 2 }).scene)
  console.log('Both first attempts reproduced the reviewed files and restored the initial finish')
} finally {
  rmSync(home, { recursive: true, force: true })
}
