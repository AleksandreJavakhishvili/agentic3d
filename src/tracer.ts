import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, writeFile, rename, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { BufferGeometry, Float32BufferAttribute, Color, Matrix3, Matrix4, Vector3 } from 'three'
import { PNG } from 'pngjs'
import { basis, panels } from './optics.js'
import { root } from './workspace.js'
import type { Frame } from './types.js'

const run = promisify(execFile)
export type TraceOptions = {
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
export function encodeFrame({ scene, model }: Frame, { width, height, samples }: TraceOptions) {
  const instances = Object.values(model.objects)
  const n = instances.reduce((count, obj) => count + model.meshes[obj.mesh].indices.length, 0)
  if (n > 12_000_000) throw Error('Render exceeds four million triangles')
  const materials = Object.keys(scene.materials)
  const indices = new Map(materials.map((name, i) => [name, i]))
  const lights = panels(scene)
  const raw = new ArrayBuffer(24 + 64 + 32 * n + 32 * materials.length + 64 * lights.length)
  new Uint32Array(raw, 0, 6).set([n / 3, materials.length, lights.length, width, height, samples])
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
function encodePNG(bytes: Buffer, options: TraceOptions, exposure: number) {
  const { width, height, samples } = options
  if (bytes.length !== width * height * 16) throw Error('Incomplete render')
  const floats = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4)
  const image = new PNG({ width, height })
  const factor = (0.73 * 2 ** exposure) / samples
  for (let i = 0; i < floats.length; i++) {
    if (i % 4 === 3) {
      image.data[i] = 255
      continue
    }
    const x = Math.max(0, floats[i] * factor)
    if (!Number.isFinite(x)) throw Error('Nonfinite radiance')
    const y = Math.min(1, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14))
    image.data[i] = Math.round(255 * (y <= 0.0031308 ? 12.92 * y : 1.055 * y ** (1 / 2.4) - 0.055))
  }
  return PNG.sync.write(image, { deflateLevel: 3 })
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
      const png = encodePNG(await readFile(output), options, frame.scene.exposure)
      return {
        backend,
        png,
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
