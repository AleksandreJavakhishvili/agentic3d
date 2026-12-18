import { checkShell } from '../check-shell.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { replayRun as run } from '../native-cli.mjs'
import { loadGlb } from '../../tools/load-verified-glb.mjs'

const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url)))
for (const pair of [1, 2]) {
  const home = mkdtempSync(join(tmpdir(), 'wrap-'))
  try {
    const initial = read('../rover/agentic3d-' + pair + '/first.json')
    run(home, 'replace', { base: 1, label: 'Original', scene: initial })
    const changes = read(pair + '.json')
    const deliver = { width: 512, height: 512, samples: 32, sampler: 'paired', denoise: 'studio' }
    const receipt = run(home, 'edit', { base: 2, label: 'Bands', changes, deliver })
    const dir = dirname(receipt.manifest)
    assert.deepEqual(
      readFileSync(join(dir, 'render.png')),
      readFileSync(new URL(pair + '.png', import.meta.url)),
    )
    const saved = run(home, 'inspect', {}).scene
    for (const [id, part] of Object.entries(initial.parts))
      assert.deepEqual(saved.parts[id], { ...part, ...changes.parts[id] })
    const { scene } = await loadGlb(join(dir, 'model.glb'))
    for (const id of ['Left', 'Right']) {
      assert.equal(saved.shapes[id].kind, 'extrude')
      const mesh = scene.getObjectByName(id)
      assert(mesh?.isMesh, id)
      checkShell(mesh)
    }
    run(home, 'restore', { base: 3, label: 'Undo', revision: 2 })
    assert.deepEqual(run(home, 'inspect', {}).scene, run(home, 'inspect', { revision: 2 }).scene)
    console.log('Verified pair', pair)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
