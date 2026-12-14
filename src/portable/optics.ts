import type { Geometry } from '../types.js'

export type Sampling = { size: number; ior: number }
export type Trace = (geometry: Geometry, options: Sampling) => Uint8Array
export const palette = [0x0c1220ff, 0x22d3eeff, 0xfb923cff, 0xa855f7ff]

export function fractions(pixels: Uint8Array) {
  const counts = [0, 0, 0, 0]
  for (const value of pixels) {
    if (value > 3) throw Error('Invalid ray class')
    counts[value]++
  }
  const total = pixels.length - counts[0]
  if (!total) throw Error('No face-up samples hit the cut')
  return {
    returnFraction: counts[1] / total,
    leakageFraction: counts[2] / total,
    trappedFraction: counts[3] / total,
  }
}

export function rgba(pixels: Uint8Array) {
  const data = new Uint8ClampedArray(pixels.length * 4)
  const view = new DataView(data.buffer)
  for (let i = 0; i < pixels.length; i++) view.setUint32(i * 4, palette[pixels[i]])
  return data
}

export function validate({ indices }: Geometry, { size, ior }: Sampling) {
  if (!Number.isFinite(ior) || ior < 1) throw new RangeError('Expected IOR >= 1')
  if (!Number.isSafeInteger(size) || size < 1 || size > 4096)
    throw new RangeError('Expected map size from 1 to 4096')
  if (!indices.length || indices.length % 3 || indices.length > 600000)
    throw Error('Expected 1 to 200000 triangles')
}

export function pack({ indices, positions }: Geometry, out: Float64Array) {
  for (let i = 0; i < indices.length; i++) {
    const at = indices[i] * 3
    out[i * 3] = positions[at]
    out[i * 3 + 1] = positions[at + 1]
    out[i * 3 + 2] = positions[at + 2]
  }
}

export function wasmTracer(bytes: BufferSource): Trace {
  const { memory, triangles_v1, trace_v1 } = new WebAssembly.Instance(new WebAssembly.Module(bytes))
    .exports
  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof triangles_v1 !== 'function' ||
    typeof trace_v1 !== 'function'
  )
    throw Error('Expected Exploratium optics ABI v1')
  return (geometry, options) => {
    validate(geometry, options)
    const n = geometry.indices.length * 3
    const ptr = triangles_v1(n)
    if (!ptr) throw Error('Invalid triangle buffer')
    pack(geometry, new Float64Array(memory.buffer, ptr, n))
    const output = trace_v1(options.size, options.ior)
    if (!output) throw Error('Invalid optical geometry')
    // Memory may have grown while tracing. Copy before the next request.
    return new Uint8Array(memory.buffer, output, options.size ** 2).slice()
  }
}
