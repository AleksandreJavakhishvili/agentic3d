import { PNG } from 'pngjs'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { endianness } from 'node:os'
import { z } from 'zod'
import { root } from '../workspace.js'
import type { Geometry } from '../types.js'
import {
  fractions,
  pack,
  rgba,
  validate,
  wasmTracer,
  type Sampling,
  type Trace,
} from '../portable/optics.js'
import { referenceTrace } from './reference.js'

const target = join(root, 'portable', 'target')
const native = join(target, 'release', 'exploratium-core' + (process.platform === 'win32' ? '.exe' : ''))
export const wasmFile = join(target, 'wasm32-unknown-unknown', 'release', 'exploratium_core.wasm')
export const opticsSchema = z.enum(['auto', 'typescript', 'wasm', 'native']).default('auto')
type Engine = z.output<typeof opticsSchema>
let wasm: Trace | undefined

function nativeBatch(geometries: Geometry[], options: Sampling) {
  const packets = geometries.map((g) => {
    validate(g, options)
    const n = g.indices.length * 3
    const packet = Buffer.alloc(16 + n * 8)
    packet.writeUInt32LE(n)
    packet.writeUInt32LE(options.size, 4)
    packet.writeDoubleLE(options.ior, 8)
    pack(g, new Float64Array(packet.buffer, packet.byteOffset + 16, n))
    if (endianness() === 'BE') packet.subarray(16).swap64()
    return packet
  })
  const length = options.size ** 2
  const expected = geometries.length * length
  const result = spawnSync(native, [], { input: Buffer.concat(packets), maxBuffer: expected + 65536 })
  if (result.error) throw result.error
  if (result.status !== 0 || result.stdout.length !== expected)
    throw Error('Native optical trace failed: ' + result.stderr)
  return geometries.map((_, i) => result.stdout.subarray(i * length, (i + 1) * length))
}

export function opticalEngine(requested: Engine = 'auto') {
  const engine = requested === 'auto' ? (existsSync(wasmFile) ? 'wasm' : 'typescript') : requested
  if (engine === 'native') {
    if (!existsSync(native)) throw Error('Missing native optics. Run npm run core:build')
    return { engine, batch: nativeBatch }
  }
  if (engine === 'wasm' && !wasm) {
    if (!existsSync(wasmFile)) throw Error('Missing WASM optics. Run npm run core:build')
    wasm = wasmTracer(readFileSync(wasmFile))
  }
  const trace = engine === 'wasm' ? wasm! : referenceTrace
  return {
    engine,
    batch: (geometries: Geometry[], options: Sampling) => geometries.map((g) => trace(g, options)),
  }
}

export function analyzeCut(geometry: Geometry, options: Sampling & { optics?: Engine }) {
  const [pixels] = opticalEngine(options.optics).batch([geometry], options)
  const image = new PNG({ width: options.size, height: options.size })
  image.data.set(rgba(pixels))
  return { ...fractions(pixels), map: PNG.sync.write(image) }
}
