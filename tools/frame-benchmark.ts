// Include initial evaluation in every run. Keep timing fixtures and renders
// outside the user's gallery even if the shell already specifies a workspace.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import tea from '../examples/subdivision.json' with { type: 'json' }

const home = mkdtempSync(join(tmpdir(), 'frame-benchmark-'))
process.env.AGENTIC3D_HOME = home
try {
  const { evaluate, motionFrames, openStudio } = await import('../src/sdk.js')
  const { scene } = evaluate({
    ...tea,
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.lid.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [0, 0, 75] },
          ],
        },
        {
          target: 'exposure',
          keys: [
            { time: 0, value: 0 },
            { time: 1, value: 1 },
          ],
        },
      ],
    },
  })
  const motion = [],
    lighting = []
  for (let i = 0; i < 3; i++) {
    const t = performance.now()
    let sum = 0
    for await (const frame of motionFrames(
      scene,
      Array.from({ length: 12 }, (_, i) => i / 12),
    ))
      sum += frame.model.objects.lid.matrix[0] + frame.scene.exposure
    motion.push({ ms: Math.round(performance.now() - t), sum })
  }
  const studio = openStudio()
  try {
    const { revision } = await studio.call('replace', { base: 1, label: 'Fixture', scene })
    for (let i = 0; i < 3; i++) {
      const t = performance.now()
      const trial = await studio.call('optimize_lighting', {
        revision,
        budget: 6,
        width: 96,
        height: 96,
        samples: 2,
      })
      lighting.push({
        ms: Math.round(performance.now() - t),
        score: trial.score,
        traces: trial.nativeTraces,
        backend: trial.backend,
      })
    }
    console.log(JSON.stringify({ motion, lighting }, null, 2))
  } finally {
    studio.close()
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
