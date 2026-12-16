// Reapply the original generator's export settings without editing either agent delivery.
import { readFileSync, writeFileSync } from 'node:fs'
import { evaluate, glb } from '../../../src/sdk.ts'
const file = (path: string) => new URL(path, import.meta.url)
const frame = evaluate(JSON.parse(readFileSync(file('agentic3d/scene.json'), 'utf8')))
const bytes = await glb(frame, {
  shot: false,
  motion: { fps: 60 },
  interchange: { clipName: 'Allegretto', namedMeshes: ['shoe_L', 'shoe_R', 'baton'], metalFactor: 0.64 },
})
writeFileSync(file('matched.glb'), bytes)
