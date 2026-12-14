import { navigate } from '../examples/prism-agent.js'
import level from '../examples/prism-lock.json' with { type: 'json' }
import { evaluate } from '../src/sdk.js'
import { replay } from '../src/game/session.js'
import { totalTicks } from '../src/recording.js'

// Keep both action pulses at their original ticks, but give slow courses
// the same 1200-tick movement budget as the feedback controller.
for (const backend of ['native', 'rapier']) {
  const base = structuredClone(level)
  base.physics.backend = backend
  const original = await navigate(base)
  const extended = structuredClone(original.inputs)
  for (let left = 1200 - totalTicks(extended); left > 0; left -= 600)
    extended.push({ x: 1, y: 0, ticks: Math.min(600, left) })
  const results = []
  for (const speed of [28, 36, 48, 65]) {
    for (const first of [-44, -28, -12]) {
      for (const second of [18, 34, 50]) {
        const scene = structuredClone(base)
        scene.instances.coral.position[0] = first
        scene.instances.foam.position[0] = second
        scene.game.entities.pearl.controller.speed = speed
        const frame = evaluate(scene)
        const originalWon = (await replay(frame, original.inputs)).won
        const extendedWon = (await replay(frame, extended)).won
        const recording = await navigate(scene)
        const adaptive = await replay(frame, recording.inputs)
        results.push({
          speed,
          first,
          second,
          originalWon,
          extendedWon,
          adaptiveWon: adaptive.won,
          ticks: adaptive.ticks,
        })
      }
    }
  }
  console.log(
    JSON.stringify({
      backend,
      total: results.length,
      original: results.filter((r) => r.originalWon).length,
      extended: results.filter((r) => r.extendedWon).length,
      adaptive: results.filter((r) => r.adaptiveWon).length,
      results,
    }),
  )
  if (results.some((r) => !r.adaptiveWon)) process.exitCode = 1
}
