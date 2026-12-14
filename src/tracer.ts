import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, writeFile, rename, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { BufferGeometry, Float32BufferAttribute, Color, Matrix3, Matrix4, Vector3 } from 'three'
import { z } from 'zod'
import { denoise } from './denoise.js'
import { filmic } from './filmic.js'
import { PNG } from 'pngjs'
import { basis, panels } from './optics.js'
import { root } from './workspace.js'
import type { Frame } from './types.js'

const run = promisify(execFile)
export const qualityShape = {
  toneMapping: z
    .enum(['standard', 'filmic'])
    .optional()
    .describe('Display curve after exposure. Standard preserves the original curve.'),
  denoise: z
    .boolean()
    .optional()
    .describe('Apply edge-aware noise reduction in linear light before tone mapping.'),
  adaptive: z
    .boolean()
    .optional()
    .describe('Let converged pixels stop early. Samples becomes a per-pixel maximum.'),
}
const qualitySchema = z.object(qualityShape)
export type TraceOptions = z.infer<typeof qualitySchema> & {
  width: number
  height: number
  samples: number
  backend?: 'auto' | 'metal' | 'cpu'
}
const native = join(root, 'native')
const builds = new Map<string, Promise<string>>()
const windows = process.platform === 'win32'

async function compileCpu(source: string, out: string) {
  const compilers = process.env.CXX
    ? [process.env.CXX]
    : windows
      ? ['cl.exe', 'clang-cl.exe', 'g++.exe', 'clang++.exe', 'c++.exe']
      : ['c++', 'g++', 'clang++']
  for (const compiler of compilers) {
    const msvc = /^(cl|clang-cl)(\.exe)?$/i.test(basename(compiler))
    const args = msvc
      ? ['/nologo', '/O2', '/std:c++20', '/EHsc', source, '/Fo' + out + '.obj', '/Fe' + out]
      : ['-O3', '-std=c++20', '-pthread', ...(windows ? ['-municode'] : []), source, '-o', out]
    try {
      await run(compiler, args)
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  throw Error(
    `CPU rendering requires a C++20 compiler. Tried ${compilers.join(', ')}. Set CXX to its executable path.`,
  )
}

async function build(backend: string) {
  const metal = backend === 'metal'
  const source = join(native, metal ? 'host.swift' : 'cpu.cpp')
  const dir = join(root, '.local', 'bin')
  // Preserve existing macOS cache names when a checkout is shared across OSes.
  const target = process.platform === 'darwin' ? process.arch : process.platform + '-' + process.arch
  const name = backend + '-' + target + (windows ? '.exe' : '')
  const executable = join(dir, name)
  await mkdir(dir, { recursive: true })
  const cached = await stat(executable).catch(() => null)
  if (cached && cached.mtimeMs > (await stat(source)).mtimeMs) return executable

  const staging = await mkdtemp(join(dir, backend + '-'))
  try {
    const out = join(staging, name)
    if (metal) await run('swiftc', ['-O', source, '-o', out])
    else await compileCpu(source, out)
    await rename(out, executable)
    return executable
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
// Compact, aligned world-space buffers shared by accelerated Metal and portable CPU kernels.
export function encodeFrame(
  { scene, model }: Frame,
  { width, height, samples, adaptive }: TraceOptions,
) {
  if (!Number.isInteger(samples) || samples < 1 || samples > 1024)
    throw RangeError('Expected 1–1024 samples')
  const instances = Object.values(model.objects)
  const n = instances.reduce((count, obj) => count + model.meshes[obj.mesh].indices.length, 0)
  if (n > 12_000_000) throw Error('Render exceeds four million triangles')
  const materials = Object.keys(scene.materials)
  const indices = new Map(materials.map((name, i) => [name, i]))
  const lights = panels(scene)
  const raw = new ArrayBuffer(24 + 64 + 32 * n + 32 * materials.length + 64 * lights.length)
  new Uint32Array(raw, 0, 6).set([
    n / 3,
    materials.length,
    lights.length,
    width,
    height,
    adaptive ? samples + 0x80000000 : samples,
  ])
  const data = new Float32Array(raw, 24)
  let cursor = 16,
    bottom = Infinity
  const v = new Vector3(),
    normal = new Vector3(),
    matrix = new Matrix4(),
    normals = new Matrix3()
  const generatedNormals = new Map<string, number[]>()
  for (const o of instances) {
    matrix.fromArray(o.matrix)
    normals.getNormalMatrix(matrix)
    const mesh = model.meshes[o.mesh],
      m = indices.get(o.material)!
    let sourceNormals = mesh.normals ?? generatedNormals.get(o.mesh)
    if (!sourceNormals) {
      const g = new BufferGeometry()
      g.setAttribute('position', new Float32BufferAttribute(mesh.positions, 3))
      g.setIndex(mesh.indices)
      g.computeVertexNormals()
      sourceNormals = Array.from(g.attributes.normal.array)
      generatedNormals.set(o.mesh, sourceNormals)
    }
    for (const i of mesh.indices) {
      v.fromArray(mesh.positions, i * 3).applyMatrix4(matrix)
      bottom = Math.min(bottom, v.z)
      v.toArray(data, cursor)
      data[cursor + 3] = m
      normal
        .fromArray(sourceNormals, i * 3)
        .applyNormalMatrix(normals)
        .toArray(data, cursor + n * 4)
      cursor += 4
    }
  }
  cursor += n * 4
  const { eye, target, span } = scene.camera
  const { right, up, forward } = basis(eye, target)
  data.set([
    ...eye,
    bottom,
    ...right.toArray(),
    span,
    ...up.toArray(),
    scene.environment?.strength ?? 1,
    ...forward.toArray(),
    ((scene.environment?.yaw ?? 0) * Math.PI) / 180,
  ])
  for (const name of materials) {
    const m = scene.materials[name]
    data.set(
      [
        ...new Color(m.color).toArray(),
        { metal: 1, matte: 0, glass: 2 }[m.kind],
        m.roughness,
        m.ior ?? 1.5,
        m.dispersion ?? 0,
        0,
      ],
      cursor,
    )
    cursor += 8
  }
  for (const l of lights) {
    data.set(
      [
        ...l.position,
        l.size / 2,
        ...l.right.toArray(),
        l.height / 2,
        ...l.up.toArray(),
        0,
        ...l.radiance.toArray(),
        0,
      ],
      cursor,
    )
    cursor += 16
  }
  return Buffer.from(raw)
}
function standard(x: number) {
  return Math.min(1, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14))
}
function srgb(x: number) {
  if (!Number.isFinite(x)) throw Error('Nonfinite display value')
  return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055))
}
function encodePNG(bytes: Buffer, options: TraceOptions, exposure: number) {
  const {
    width,
    height,
    samples,
    toneMapping = 'standard',
    adaptive = false,
    denoise: filter = false,
  } = options
  if (bytes.length !== width * height * 16) throw Error('Incomplete render')
  const raw = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4)
  let total = 0,
    minimum = samples,
    maximum = 0
  for (let i = 0; i < raw.length; i += 4) {
    // Both native backends scale stopped pixels to a full sample sum.
    const count = adaptive ? raw[i + 3] : samples
    if (!Number.isInteger(count) || count < 1 || count > samples)
      throw Error('Invalid native sample count')
    minimum = Math.min(minimum, count)
    maximum = Math.max(maximum, count)
    total += count
    raw[i + 3] = count
    for (let k = i; k < i + 3; k++) {
      if (!Number.isFinite(raw[k])) throw Error('Nonfinite radiance')
      if (filter) raw[k] = Math.max(0, raw[k] / samples)
    }
  }
  const floats = filter ? denoise(raw, width, height) : raw
  const factor = (0.73 * 2 ** exposure) / (filter ? 1 : samples)
  const image = new PNG({ width, height })
  for (let i = 0; i < floats.length; i += 4) {
    let r = Math.max(0, floats[i] * factor),
      g = Math.max(0, floats[i + 1] * factor),
      b = Math.max(0, floats[i + 2] * factor)
    if (toneMapping === 'filmic') [r, g, b] = filmic(r, g, b)
    else {
      r = standard(r)
      g = standard(g)
      b = standard(b)
    }
    image.data[i] = srgb(r)
    image.data[i + 1] = srgb(g)
    image.data[i + 2] = srgb(b)
    image.data[i + 3] = 255
  }
  return {
    png: PNG.sync.write(image, { deflateLevel: 3 }),
    toneMapping,
    adaptive,
    denoise: filter,
    sampling: { minimum, maximum, mean: total / (width * height), total },
  }
}
export async function traceImage(frame: Frame, options: TraceOptions) {
  const start = performance.now()
  const dir = await mkdtemp(join(tmpdir(), 'agentic3d-'))
  const input = join(dir, 'in.bin'),
    output = join(dir, 'out.bin')
  try {
    await writeFile(input, encodeFrame(frame, options))
    const useMetal = process.platform === 'darwin' && process.arch === 'arm64'
    async function trace(backend: string) {
      if (!builds.has(backend)) {
        builds.set(
          backend,
          build(backend).catch((error) => {
            builds.delete(backend)
            throw error
          }),
        )
      }
      const exe = await builds.get(backend)!
      const args = backend === 'metal' ? [join(native, 'trace.metal'), input, output] : [input, output]
      const { stdout } = await run(exe, args, { timeout: 600000 })
      const display = encodePNG(await readFile(output), options, frame.scene.exposure)
      return {
        backend,
        ...display,
        diagnostics: stdout.trim(),
        elapsedMs: Math.round(performance.now() - start),
      }
    }
    if (options.backend && options.backend !== 'auto') return await trace(options.backend)
    if (!useMetal) return await trace('cpu')
    try {
      return await trace('metal')
    } catch (error) {
      const fallback = await trace('cpu')
      return { ...fallback, fallbackReason: String(error) }
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
