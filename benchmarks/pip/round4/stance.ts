import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Vector3 } from 'three'
import { localPose } from '../../../src/pose.js'
import { describeBoundaries } from '../../../src/boundaries.js'
import type { Input } from '../../../src/sdk.js'

const home = mkdtempSync(join(tmpdir(), 'pip-stance-'))
process.env.AGENTIC3D_HOME = home
const { reviewPair } = await import('../../../src/render-review.js')
const { openStudio, sceneSchema } = await import('../../../src/sdk.js')
const { local } = await import('../../../src/workspace.js')
if (local !== home) throw Error('Isolated workspace required')
const studio = openStudio()
try {
  const scene = sceneSchema.parse(
    JSON.parse(readFileSync(new URL('./agentic3d/scene.json', import.meta.url), 'utf8')),
  )
  const parts = scene.parts!
  // The submitted toes are separate root spheres. Attach them in place so
  // they follow each boot. Both boots have only a world Z rotation.
  const feet = { boot16: ['toe17', 'toe18', 'toe19'], boot21: ['toe22', 'toe23', 'toe24'] }
  for (const [boot, toes] of Object.entries(feet)) {
    const inverse = localPose(parts[boot]).invert()
    for (const name of toes) {
      const toe = parts[name]
      toe.position = new Vector3(...toe.position).applyMatrix4(inverse).toArray()
      toe.rotation = [0, 0, -parts[boot].rotation![2]]
      toe.parent = boot
    }
  }
  const base = (await studio.call('inspect', {})).revision
  const { revision } = await studio.call('replace', {
    base,
    label: 'Stance study',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const changes = {
    capBoundaries: { coin: describeBoundaries(scene.assets!.coin).loops.map((l) => l.vertex) },
  }
  const options = {
    revision,
    objects: Object.keys(feet),
    planeZ: 0.29,
    tolerance: 0.001,
    loadXY: [0, 0] as [number, number],
    seat: true,
    changes,
  }
  const seated = await studio.call('support', options)
  const adjusted = await studio.call('support', { ...options, minMargin: 0.02 })
  const { verified, shiftXY, changes: proposal } = adjusted.fit!
  const pairs = Object.entries(feet).flatMap(([first, toes], i) =>
    [...toes, i ? 'leg20' : 'leg15'].map((second) => ({ first, second, max: 0.001 })),
  )
  const audit = await studio.call('audit_gaps', { revision, pairs, changes: proposal })
  if (!audit.passed) throw Error('Boot attachment gap')
  async function shot(changes: Input<'render'>['changes']) {
    const result = await studio.call('render', {
      revision,
      changes,
      width: 1024,
      height: 1024,
      samples: 64,
      sampler: 'progressive',
      denoise: true,
      toneMapping: 'filmic',
      backend: 'metal',
    })
    return readFileSync(result.png)
  }
  const before = await shot(changes)
  const after = await shot(proposal)
  const pair = reviewPair(
    { label: 'Original stance', png: before },
    { label: 'Seated with 0.02 mm margin', png: after },
  )
  const output = (suffix: string) => new URL('../../../../Pip stance.' + suffix, import.meta.url)
  writeFileSync(output('html'), pair.html)
  writeFileSync(output('png'), after)
  console.log(
    JSON.stringify(
      {
        before: seated.parts,
        verticalOnly: seated.fit?.verified.marginMm,
        shiftXY,
        after: verified.parts,
        margin: verified.marginMm,
        attachments: pairs.length,
        hashes: pair.hashes,
      },
      null,
      2,
    ),
  )
} finally {
  studio.close()
  rmSync(home, { recursive: true, force: true })
}
