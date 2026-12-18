// Replay the qualified asset lookup that interrupted the first rover trial.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { run } from '../native-cli.mjs'

for (const pair of [1, 2]) {
  const home = mkdtempSync(join(tmpdir(), 'asset-keys-'))
  try {
    const scene = JSON.parse(
      readFileSync(new URL('./agentic3d-' + pair + '/first.json', import.meta.url)),
    )
    const qualified = structuredClone(scene)
    const parts = {}
    for (const [id, part] of Object.entries(qualified.parts)) {
      if (part.shape !== 'procedural') continue
      part.asset = 'shapes.' + part.asset
      parts[id] = { asset: part.asset }
    }
    assert.ok(Object.keys(parts).length)
    const deliver = { width: 128, height: 128, samples: 4 }
    const save = (base, source) =>
      dirname(
        run(home, 'replace', {
          base,
          label: 'Rover',
          scene: source,
          deliver,
        }).manifest,
      )
    const direct = save(1, scene)
    const expected = run(home, 'inspect', {}).scene
    const alternate = save(2, qualified)
    assert.deepEqual(run(home, 'inspect', {}).scene, expected)
    for (const file of ['model.glb', 'render.png'])
      assert.ok(readFileSync(join(direct, file)).equals(readFileSync(join(alternate, file))), file)
    run(home, 'edit', { base: 3, label: 'Reapply', changes: { parts, name: 'Edited' } })
    assert.deepEqual(run(home, 'inspect', {}).scene, { ...expected, name: 'Edited' })
    run(home, 'restore', { base: 4, label: 'Undo', revision: 3 })
    assert.deepEqual(run(home, 'inspect', {}).scene, expected)
    console.log('Rover', pair, Object.keys(parts).length, 'qualified references verified')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
