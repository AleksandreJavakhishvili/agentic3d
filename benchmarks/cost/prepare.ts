import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { evaluate, patch } from '../../src/scene.js'
import { encodeFrame } from '../../src/tracer.js'
import { describeBoundaries } from '../../src/boundaries.js'
import { sceneSchema } from '../../src/schema.js'

const custom = process.env.COMPARISON_SCENE
export const settings = {
  width: custom ? 960 : 1024,
  height: custom ? 600 : 1024,
  samples: 64,
  denoise: true,
  sampler: 'progressive',
  toneMapping: 'filmic',
} as const
export const folder = process.argv[2]
const source = sceneSchema.parse(
  JSON.parse(
    readFileSync(custom || new URL('../pip/round4/agentic3d/scene.json', import.meta.url), 'utf8'),
  ),
)
const coin = custom ? undefined : describeBoundaries(source.assets!.coin).loops.map((l) => l.vertex)
export function prepare() {
  const frame = evaluate(
    patch(source, {
      ...(coin ? { capBoundaries: { coin } } : {}),
      exposure: custom ? 0 : source.exposure,
      environment: { strength: 0 },
    }),
  )
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'frame.bin'), encodeFrame(frame, settings))
  return frame
}
