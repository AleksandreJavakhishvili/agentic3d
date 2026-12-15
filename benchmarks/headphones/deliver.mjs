// Run in an isolated studio. Keep the original artist files and benchmark scores intact.
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NodeIO, getBounds } from '@gltf-transform/core'

const workspace = mkdtempSync(join(tmpdir(), 'headphone-delivery-'))
process.env.AGENTIC3D_HOME = workspace
const { openStudio } = await import('../../src/sdk.js')
const original = process.cwd()
try {
  process.chdir(workspace)
  await import('./full/make.ts')
} finally {
  process.chdir(original)
}
const source = JSON.parse(readFileSync(join(workspace, 'scene.json')))
const studio = openStudio()
try {
  const base = (await studio.call('inspect', {})).revision
  assert.equal(base, 1, 'Use a fresh workspace')
  const { revision } = await studio.call('replace', {
    base,
    scene: source,
    label: 'Original headphones',
  })
  const result = await studio.call('deliver_product', {
    revision,
    changes: {
      materials: {
        Midnight_nappa: { color: '#133d32' },
        Marine_welt: { color: '#356555' },
        Anodized_indigo: { color: '#164437' },
        Acoustic_knit: { color: '#102d24' },
        Copper: { color: '#e5c48f' },
      },
    },
    ground: { floor: 'part1', requireContacts: ['part6', 'part43'] },
    product: { heightMm: 200, turntableSeconds: 4, review: true },
  })
  const root = (await new NodeIO().read(join(result.folder, 'product.glb'))).getRoot()
  const nodes = root.listNodes().filter((n) => n.getMesh())
  assert.equal(nodes.length, 107)
  assert.ok(!nodes.some((n) => n.getName() === 'part1'))
  assert.equal(root.listAnimations().length, 1)
  const { min, max } = getBounds(root.listScenes()[0])
  const heightMm = (max[1] - min[1]) * 1000
  assert.ok(Math.abs(heightMm - 200) < 0.001)
  assert.ok(Math.abs(heightMm - result.audit.heightMm) < 1e-6)
  assert.equal(result.audit.turntableSeconds, 4)
  assert.deepEqual(
    result.audit.contacts.map((c) => c.name),
    ['part6', 'part43'],
  )
  assert.ok(result.audit.contacts.every((c) => Math.abs(c.clearanceMm) < 0.001))
  assert.equal((await studio.call('inspect', {})).revision, revision)
  console.log(
    JSON.stringify({
      folder: result.folder,
      backend: result.backend,
      elapsedMs: result.elapsedMs,
      heightMm,
      audit: result.audit,
      deltaZ: result.ground.deltaZ,
    }),
  )
} finally {
  studio.close()
}
