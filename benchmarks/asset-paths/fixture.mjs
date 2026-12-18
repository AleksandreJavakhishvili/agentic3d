import { readFileSync } from 'node:fs'

export const original = JSON.parse(
  readFileSync(new URL('../rover/agentic3d-1/first.json', import.meta.url)),
)
export const qualified = structuredClone(original)
for (const part of Object.values(qualified.parts)) {
  if (part.shape === 'procedural') part.asset = 'shapes.' + part.asset
}
