// Post-trial geometry experiment. The timed artist sessions are unchanged.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { run } from '../native-cli.mjs'
import { loadGlb } from '../../tools/load-verified-glb.mjs'
import { createHash } from 'node:crypto'
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const results = []
for (const i of [1, 2]) {
  const path = (name) => new URL('./agentic3d-' + i + '/' + name, import.meta.url)
  const home = mkdtempSync(join(tmpdir(), 'bird-loop-'))
  try {
    const scene = JSON.parse(readFileSync(path('revised.json')))
    const before = Object.keys(scene.parts).length
    const [x, y, z, spacing, radius, tube, material, pattern] =
      i === 1
        ? [20, 0, 86, 10.08, 8.75, 2.05, 'Brass', /^Key(Left|Right)Arc/]
        : [26, -7, 89, 9.4, 8.35, 2.275, 'brass', /^bow_/]
    for (const id of Object.keys(scene.parts)) if (pattern.test(id)) delete scene.parts[id]
    const profile = Array.from({ length: 24 }, (_, j) => {
      const a = (j * Math.PI) / 12
      return [radius + tube * Math.cos(a), tube * Math.sin(a)]
    })
    scene.shapes ??= {}
    scene.shapes.loop = { kind: 'lathe', closed: true, profile, segments: 80 }
    const diameter = 2 * (radius + tube)
    const angle = (-33 * Math.PI) / 180
    for (const sign of [-1, 1]) {
      scene.parts[sign < 0 ? 'leftLoop' : 'rightLoop'] = {
        shape: 'procedural',
        asset: 'loop',
        material,
        position: [x + spacing * sign * Math.cos(angle), y + spacing * sign * Math.sin(angle), z],
        rotation: [90, -33, 0],
        dimensions: [diameter, diameter, 2 * tube],
      }
    }
    const deliver = { width: 512, height: 512, samples: 32, sampler: 'paired', denoise: 'smooth' }
    const shot = run(home, 'replace', { base: 1, label: 'Hollow key', scene, deliver })
    const dir = dirname(shot.manifest)
    const glb = join(dir, 'model.glb')
    const model = await loadGlb(glb)
    const loops = []
    model.scene.traverse((o) => {
      if (o.isMesh && /^(left|right)Loop$/.test(o.name)) loops.push(o)
    })
    assert.equal(loops.length, 2)
    assert.equal(loops[0].geometry, loops[1].geometry)
    const rebuilt = run(home, 'render', { revision: 2, settingsFrom: 2 })
    for (const file of ['render.png', 'model.glb', 'scene.json'])
      assert.equal(hash(join(dir, file)), hash(join(dirname(rebuilt.manifest), file)))
    copyFileSync(join(dir, 'render.png'), path('hollow.png'))
    results.push({
      i,
      before,
      after: Object.keys(scene.parts).length,
      glb: hash(glb),
      png: hash(join(dir, 'render.png')),
    })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
writeFileSync(new URL('loops.json', import.meta.url), JSON.stringify(results, null, 2) + '\n')
