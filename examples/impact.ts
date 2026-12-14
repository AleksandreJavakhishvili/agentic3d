// Open physics.json first. The comparison uses the same revision and shot.
import { openStudio, type Input } from '../src/sdk.js'

const studio = openStudio()
try {
  const { revision } = await studio.call('inspect', {})
  const args: Input<'simulate'> = {
    revision,
    backend: 'native',
    steps: 120,
    stride: 120,
    stop: { kind: 'contact', pair: ['marble', 'tray'], phase: 'begin' },
  }
  async function shot(capture: true | 'impact', label: string) {
    const run = await studio.call('simulate', { ...args, capture })
    if (!run.breakpoint || !run.capture) throw Error('Missing tray contact')
    const gap = await studio.call('surface_gap', { ...run.capture, first: 'marble', second: 'tray' })
    const { renderId, png } = await studio.call('render', {
      ...run.capture,
      label,
      backend: 'cpu',
      width: 1120,
      height: 680,
      samples: 128,
      denoise: true,
      sampler: 'progressive',
      toneMapping: 'filmic',
      changes: { camera: { eye: [14, -112, 26], target: [-14, 0, 6], span: 32 }, exposure: 0.5 },
    })
    return {
      renderId,
      png,
      gapMm: gap.distance,
      seconds: run.impact?.seconds ?? run.breakpoint.tick * run.dt,
    }
  }
  const impact = await shot('impact', 'First contact')
  const rebound = await shot(true, 'End of tick')
  const review = await studio.call('compare_renders', {
    first: { revision, renderId: impact.renderId },
    second: { revision, renderId: rebound.renderId },
  })
  console.log(JSON.stringify({ impact, rebound, review: review.path }, null, 2))
} finally {
  studio.close()
}
