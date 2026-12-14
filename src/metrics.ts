import type { PNG } from 'pngjs'
function pixelLuma(r: number, g: number, b: number) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function measurePixels({ data, width, height }: Pick<PNG, 'data' | 'width' | 'height'>) {
  let highlights = 0,
    shadows = 0,
    total = 0
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]]
    if (Math.max(r, g, b) >= 254) highlights++
    if (Math.max(r, g, b) <= 2) shadows++
    total += pixelLuma(r, g, b)
  }
  const pixels = width * height
  return {
    width,
    height,
    meanLuma: total / pixels,
    highlightFraction: highlights / pixels,
    shadowFraction: shadows / pixels,
  }
}

export function measureForeground(
  mask: Uint8Array | Uint32Array,
  data: Buffer,
  shadowFloor?: number,
  label = 1,
) {
  let pixels = 0,
    sum = 0,
    squares = 0,
    shadowDeficit = 0,
    clipped = 0
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== label) continue
    const r = data[4 * i],
      g = data[4 * i + 1],
      b = data[4 * i + 2]
    const luma = pixelLuma(r, g, b)
    const peak = Math.max(r, g, b)
    if (peak >= 254 || peak <= 2) clipped++
    if (shadowFloor) shadowDeficit += Math.max(0, 1 - luma / shadowFloor)
    sum += luma
    squares += luma * luma
    pixels++
  }
  const meanLuma = sum / pixels
  return {
    pixels,
    meanLuma,
    contrast: Math.sqrt(Math.max(0, squares / pixels - meanLuma ** 2)),
    clipping: clipped / pixels,
    ...(shadowFloor !== undefined && { shadowDeficit: shadowDeficit / pixels }),
  }
}
