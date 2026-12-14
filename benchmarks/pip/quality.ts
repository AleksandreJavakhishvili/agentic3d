import { mkdtempSync, rmSync, readFileSync, copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const home = mkdtempSync(join(tmpdir(), 'pip-study-'))
process.env.AGENTIC3D_HOME = home
const { openStudio } = await import('../../src/sdk.js')
const { measure } = await import('../../src/render.js')
const studio = openStudio()
const file = (name: string) => fileURLToPath(new URL('./agentic3d/' + name, import.meta.url))
try {
  const { revision: base } = await studio.call('inspect', {})
  const { revision } = await studio.call('replace', {
    base,
    label: 'Original Pip',
    scene: JSON.parse(readFileSync(file('scene.json'), 'utf8')),
  })
  const quality = { toneMapping: 'filmic', denoise: true } as const
  const trial = await studio.call('optimize_lighting', {
    revision,
    ...quality,
    strategy: 'camera-fill',
    region: { x: 0.18, y: 0.24, width: 0.45, height: 0.31 },
    targetLuma: 146,
    budget: 6,
    width: 256,
    height: 256,
    samples: 12,
  })
  const { changes } = trial
  const options = { revision, width: 1024, height: 1024, samples: 64 }
  const fixed = await studio.call('render', { ...options, ...quality, label: 'Same lights' })
  const final = await studio.call('render', {
    ...options,
    ...quality,
    changes,
    adaptive: true,
    label: 'Portrait lighting',
  })
  copyFileSync(fixed.png, file('fixed.png'))
  copyFileSync(final.png, file('portrait.png'))
  function stats({ backend, sampling, metrics }: typeof fixed) {
    return { backend, sampling, metrics }
  }
  const report = {
    options,
    quality,
    original: measure(readFileSync(file('result.png'))),
    fixed: stats(fixed),
    portrait: stats(final),
    lighting: trial.settings,
    changes,
    trials: trial.candidates.map(({ score, metrics, changes }) => ({ score, metrics, changes })),
  }
  writeFileSync(file('portrait.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(report)
} finally {
  studio.close()
  rmSync(home, { recursive: true, force: true })
}
