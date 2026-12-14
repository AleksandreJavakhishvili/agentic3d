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

export function psnrDb(mse: number) {
  return mse === 0 ? 'Infinity' : 10 * Math.log10(255 ** 2 / mse)
}

type Raster = Pick<PNG, 'data' | 'width' | 'height'>
export function pixelDifference(a: Raster, b: Raster, tolerance = 0) {
  const { width, height } = a
  if (width !== b.width || height !== b.height) throw Error('Render dimensions must match')
  if (!Number.isInteger(tolerance) || tolerance < 0 || tolerance > 255)
    throw Error('Expected integer tolerance from 0 to 255')
  let squared = 0,
    changed = 0,
    peak = 0,
    left = width,
    top = height,
    right = -1,
    bottom = -1
  for (let i = 0; i < width * height; i++) {
    let delta = 0
    for (let c = 4 * i; c < 4 * i + 3; c++) {
      const error = Math.abs(a.data[c] - b.data[c])
      squared += error * error
      delta = Math.max(delta, error)
    }
    peak = Math.max(peak, delta)
    if (delta <= tolerance) continue
    changed++
    const x = i % width,
      y = Math.floor(i / width)
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  const mse = squared / (3 * width * height)
  return {
    width,
    height,
    mse,
    rmse: Math.sqrt(mse),
    psnrDb: psnrDb(mse),
    peak,
    tolerance,
    changed,
    changedFraction: changed / (width * height),
    bounds: changed ? { x: left, y: top, width: right - left + 1, height: bottom - top + 1 } : null,
  }
}
