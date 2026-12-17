import { readFileSync } from 'node:fs'
import { PNG } from 'pngjs'

// Compare display RGB bytes, ignoring alpha. Positive bias means a brighter candidate.
export function error(reference, candidate) {
  const a = PNG.sync.read(readFileSync(reference))
  const b = PNG.sync.read(readFileSync(candidate))
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`PNG size mismatch: ${a.width}x${a.height} vs ${b.width}x${b.height}`)
  }

  const pixels = a.width * a.height
  let rgbSquared = 0
  let lumaSquared = 0
  let chromaSquared = 0
  let lumaSum = 0
  for (let i = 0; i < pixels * 4; i += 4) {
    const dr = b.data[i] - a.data[i]
    const dg = b.data[i + 1] - a.data[i + 1]
    const db = b.data[i + 2] - a.data[i + 2]
    const mean = (dr + dg + db) / 3
    const luma = 0.2126 * dr + 0.7152 * dg + 0.0722 * db

    rgbSquared += dr ** 2 + dg ** 2 + db ** 2
    chromaSquared += (dr - mean) ** 2 + (dg - mean) ** 2 + (db - mean) ** 2
    lumaSquared += luma ** 2
    lumaSum += luma
  }

  const result = {
    rgb: Math.sqrt(rgbSquared / (3 * pixels)),
    luma: Math.sqrt(lumaSquared / pixels),
    chroma: Math.sqrt(chromaSquared / (3 * pixels)),
    bias: lumaSum / pixels,
  }
  if (!Object.values(result).every(Number.isFinite)) throw new Error('Non-finite PNG error metric')
  return result
}
