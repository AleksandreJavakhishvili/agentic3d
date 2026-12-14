import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { evaluate, patch } from '../../src/scene.js'
import { encodeFrame } from '../../src/tracer.js'
import { describeBoundaries } from '../../src/boundaries.js'
import { sceneSchema } from '../../src/schema.js'

export const settings = {
  width: 1024,
  height: 1024,
  samples: 64,
  denoise: true,
  sampler: 'progressive',
  toneMapping: 'filmic',
} as const
export const folder = process.argv[2]
const source = sceneSchema.parse(
  JSON.parse(readFileSync(new URL('../pip/round4/agentic3d/scene.json', import.meta.url), 'utf8')),
)
const coin = describeBoundaries(source.assets!.coin).loops.map((l) => l.vertex)
export function prepare() {
  const frame = evaluate(patch(source, { capBoundaries: { coin }, environment: { strength: 0 } }))
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'frame.bin'), encodeFrame(frame, settings))
  return frame
}
