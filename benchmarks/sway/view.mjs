// Reproduce the paired playback video with Chrome and ffmpeg.
import { pairedPlayer } from '../paired-player.mjs'
import { readFileSync } from 'node:fs'
const support = process.argv.includes('--support')
const balance = support || process.argv.includes('--balance')
const walk = balance || process.argv.includes('--walk')
const trial = process.argv.includes('--trial')
const prefix = trial || walk ? '' : process.argv.includes('--revision') ? 'revision/' : ''
const paths = support
  ? ['balanced.glb', 'dense.glb']
  : balance
    ? ['balanced.glb', 'tall.glb']
    : walk
      ? ['walk.glb', 'walk.glb']
      : trial
        ? ['a1/result.glb', 'b1/result.glb']
        : ['agentic3d/result.glb', 'blender/result.glb']
const data = paths.map((path) =>
  readFileSync(new URL(prefix + path, import.meta.url)).toString('base64'),
)
async function margins() {
  const { auditGlbSupport } = await import('../../src/sdk.js')
  const { fullBody, supportCheck } = await import('./loads.mjs')
  return Promise.all(
    data.map(async (file) => {
      const { timeline } = await auditGlbSupport(
        Buffer.from(file, 'base64'),
        supportCheck(fullBody, 240),
      )
      return timeline.map((r) => r.marginMm)
    }),
  )
}
await pairedPlayer({
  data,
  walk,
  balance,
  series: support ? await margins() : null,
  labels: support
    ? ['48 fps · 2 mm planning margin', '240 fps · 6 mm planning margin']
    : balance
      ? ['60 + 60 mm links', '70 + 80 mm links']
      : walk
        ? ['Four steps · Front', 'Side']
        : trial
          ? ['Custom calculations', 'Agentic3D helper']
          : ['Agentic3D', 'Blender'],
  preview: new URL(
    support
      ? 'support.png'
      : balance
        ? 'balance.png'
        : walk
          ? 'walk.png'
          : trial
            ? 'trial.png'
            : prefix + 'preview.png',
    import.meta.url,
  ),
  movie: process.argv.slice(2).find((s) => !s.startsWith('--')) ?? 'sway.mp4',
})
