import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { run } from '../native-cli.mjs'
import { loadGlb } from '../../tools/load-verified-glb.mjs'

const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url)))
// Creases can split indices. Weld identical exported positions before checking
// that each directed triangle edge has exactly one opposing edge.
function checkShell({ geometry: g }) {
  const edges = new Set()
  const pos = g.attributes.position
  const vertex = (i) => {
    const id = g.index ? g.index.getX(i) : i
    return [pos.getX(id), pos.getY(id), pos.getZ(id)].join(',')
  }
  for (let i = 0; i < (g.index?.count ?? pos.count); i += 3) {
    for (let j = 0; j < 3; j++) {
      const a = vertex(i + j),
        b = vertex(i + ((j + 1) % 3))
      assert.notEqual(a, b)
      const key = a + ' ' + b
      assert(!edges.has(key))
      edges.add(key)
    }
  }
  assert(edges.size > 0)
  for (const edge of edges) assert(edges.has(edge.split(' ').reverse().join(' ')))
}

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
