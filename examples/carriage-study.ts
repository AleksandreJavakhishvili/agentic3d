import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import scene from './carriage.json' with { type: 'json' }

const home = mkdtempSync(join(tmpdir(), 'carriage-'))
process.env.AGENTIC3D_HOME = home
const { openStudio } = await import('../src/sdk.js')
const { local } = await import('../src/workspace.js')
if (local !== home) throw Error('Isolated workspace required')
const studio = openStudio()
try {
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Traverse',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const options = {
    revision,
    objects: ['left', 'right'],
    loads: [
      { object: 'base', kg: 2 },
      { object: 'payload', kg: 3 },
    ],
    planeZ: 0,
    minMargin: 2,
    times: Array.from({ length: 121 }, (_, i) => i / 30),
    summaryOnly: true,
    review: true,
  }
  const results = []
  for (const [label, changes] of [
    ['Carriage', undefined],
    ['Carriage wide', { parts: { right: { position: [19, 0, 2.5] as [number, number, number] } } }],
  ] as const) {
    const { review, ...report } = await studio.call('audit_support', { ...options, changes })
    copyFileSync(review!, new URL('../../' + label + '.html', import.meta.url))
    const shot = await studio.call('render', {
      revision,
      changes,
      time: report.lowestMarginSample!,
      backend: 'cpu',
      sampler: 'progressive',
      samples: 64,
      denoise: true,
      width: 960,
      height: 640,
    })
    copyFileSync(shot.png, new URL('../../' + label + '.png', import.meta.url))
    results.push({ label, ...report })
  }
  if ((await studio.call('inspect', {})).revision !== revision)
    throw Error('Unexpected change to project history')
  console.log(JSON.stringify(results, null, 2))
} finally {
  studio.close()
  rmSync(home, { recursive: true, force: true })
}
