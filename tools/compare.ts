import assert from 'node:assert/strict'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const pin = 'ad920b892b0e4db71b7876c4367418a1d02ffeca'
const engines = ['Exploratium', 'Sculta'] as const
type Engine = (typeof engines)[number]

function assembly(count: number) {
  const parts = Array.from({ length: count }, (_, i) => ({
    name: 'b' + i,
    shape: 'box',
    material: 'clay',
    position: [(i % 8) * 15 - 53, (Math.floor(i / 8) % 8) * 13 - 43, Math.floor(i / 64) * 11 + 5],
    dimensions: [8 + 2 * (i % 3), 6 + 2 * (i % 2), 4 + 2 * (i % 4)],
  }))
  const scene = {
    version: 1,
    name: 'Lattice',
    generator: 'assembly',
    parameters: {},
    camera: { eye: [200, -200, 100], target: [0, 0, 0], span: 180 },
    lights: {},
    exposure: 0,
    materials: { clay: { kind: 'matte', color: '#cccccc', roughness: 0.5 } },
    parts: Object.fromEntries(parts.map(({ name, ...p }) => [name, p])),
  }
  const script = [
    'units("mm")',
    ...parts.map((p) => p.name + ' = box(' + p.dimensions + ', at=(' + p.position + '))'),
  ].join('\n')
  return { parts, Exploratium: JSON.stringify(scene), Sculta: script }
}

// Match all six faces per box. Either quad diagonal and any vertex order are valid.
async function verify(bytes: Buffer, parts: ReturnType<typeof assembly>['parts']) {
  const { NodeIO } = await import('@gltf-transform/core')
  const { Vector3, Matrix4 } = await import('three')
  const doc = await new NodeIO().readBinary(bytes)
  const root = doc.getRoot()
  assert.equal(root.listScenes().length, 1)
  assert.equal(root.listCameras().length, 0)
  assert(!root.listExtensionsUsed().some((e) => e.extensionName === 'KHR_lights_punctual'))
  const pending = new Map(parts.map((p) => [p.name, p]))
  root.listScenes()[0].traverse((node) => {
    const mesh = node.getMesh()
    if (!mesh) return
    const name = node.getName(),
      part = pending.get(name)
    assert(part, 'Unexpected or duplicate box ' + name)
    pending.delete(name)
    const transform = new Matrix4().fromArray(node.getWorldMatrix())
    const faces = new Map<number, number[]>()
    for (const primitive of mesh.listPrimitives()) {
      assert.equal(primitive.getMode(), 4)
      const pos = primitive.getAttribute('POSITION')!,
        idx = primitive.getIndices()
      const vertices: number[][] = Array.from({ length: pos.getCount() }, (_, i) => {
        const v = new Vector3()
          .fromArray(pos.getElement(i, []))
          .applyMatrix4(transform)
          .multiplyScalar(1000)
        return [v.x, -v.z, v.y].map((x, a) => {
          const u = ((x - part.position[a]) * 2) / part.dimensions[a]
          assert(Math.abs(Math.abs(u) - 1) < 1e-5, 'Wrong world corner on ' + name)
          return Math.sign(u)
        })
      })
      for (let i = 0; i < (idx?.getCount() ?? vertices.length); i += 3) {
        const tri = [0, 1, 2].map((j) => vertices[idx ? idx.getScalar(i + j) : i + j])
        const [a, b, c] = tri.map((t) => new Vector3().fromArray(t))
        const normal = b.sub(a).cross(c.sub(a))
        assert.equal(normal.lengthSq(), 16)
        assert.equal(normal.dot(a), 4, 'Bad face winding on ' + name)
        const axis = tri[0].findIndex((s, k) => tri.every((t) => t[k] === s))
        assert(axis >= 0)
        const key = (axis + 1) * tri[0][axis]
        const corners = tri.map((t) => t[(axis + 1) % 3] + 2 * t[(axis + 2) % 3])
        const missing = [-3, -1, 1, 3].find((x) => !corners.includes(x))!
        faces.set(key, [...(faces.get(key) ?? []), missing])
      }
    }
    assert.equal(faces.size, 6)
    for (const pair of faces.values()) {
      assert.equal(pair.length, 2)
      assert.equal(pair[0] + pair[1], 0, 'Triangles must cover complementary halves')
    }
  })
  assert.equal(pending.size, 0, 'Missing boxes')
}

async function benchmark(repo: string, dir: string) {
  assert.equal(execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), pin)
  execFileSync('git', ['-C', repo, 'diff', '--quiet', 'HEAD', '--'])
  const args = {
    Exploratium: [
      process.execPath,
      '--import',
      import.meta.resolve('tsx'),
      fileURLToPath(new URL('../src/mcp.ts', import.meta.url)),
    ],
    Sculta: [join(repo, 'target/release/sculta-mcp'), '--root', dir],
  }
  const options = { cwd: dir, env: { ...process.env, EXPLORATIUM_HOME: dir } }
  const request = (name: string, params: object) =>
    JSON.stringify({
      jsonrpc: '2.0',
      method: 'tools/call',
      id: 1,
      params: { name, arguments: params },
    }) + '\n'
  function check(line: string) {
    const r = JSON.parse(line)
    assert(r.result && !r.result.isError, line.slice(0, 300))
  }
  function persistent(engine: Engine) {
    const [cmd, ...argv] = args[engine]
    const proc = spawn(cmd, argv, { ...options, stdio: ['pipe', 'pipe', 'inherit'] })
    const replies = createInterface({ input: proc.stdout })[Symbol.asyncIterator]()
    return {
      close: () => proc.kill(),
      async call(line: string) {
        proc.stdin.write(line)
        const reply = await replies.next()
        assert(!reply.done, 'Worker exited')
        return reply.value
      },
    }
  }
  const results = []
  for (const count of [8, 64, 256, 512]) {
    const input = assembly(count)
    for (const mode of ['cold', 'warm']) {
      const warm = mode === 'warm'
      const workers = warm
        ? { Exploratium: persistent('Exploratium'), Sculta: persistent('Sculta') }
        : null
      const samples: Record<Engine, number[]> = { Exploratium: [], Sculta: [] }
      const responseBytes = new Map<Engine, number>()
      const sizes = new Map<Engine, number>()
      try {
        for (let i = warm ? -5 : 0; i < (warm ? 20 : 6); i++) {
          for (const engine of i % 2 ? [...engines].reverse() : engines) {
            const path = join(dir, engine + '.glb')
            rmSync(path, { force: true })
            const line =
              engine === 'Exploratium'
                ? request('compile_glb', { source: input[engine], shot: false })
                : request('eval', {
                    code: input[engine],
                    scene: true,
                    strict: false,
                    out: [path],
                  })
            if (workers && engine === 'Sculta')
              check(await workers.Sculta.call(request('tx', { action: 'reset' })))
            const [cmd, ...argv] = args[engine]
            const start = performance.now()
            let reply: string
            if (workers) reply = await workers[engine].call(line)
            else {
              const r = spawnSync(cmd, argv, {
                ...options,
                input: line,
                encoding: 'utf8',
                timeout: 30000,
                maxBuffer: 8 * 1024 * 1024,
              })
              if (r.status !== 0) throw r.error ?? Error(r.stderr)
              reply = r.stdout
            }
            const ms = performance.now() - start
            check(reply)
            responseBytes.set(engine, Buffer.byteLength(reply.trimEnd()))
            const artifact =
              engine === 'Sculta' ? path : JSON.parse(JSON.parse(reply).result.content[0].text).asset
            const bytes = readFileSync(artifact)
            if (engine === 'Exploratium') {
              const header = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
              assert.equal(header.asset.generator, 'Exploratium')
            }
            await verify(bytes, input.parts)
            if (engine === 'Exploratium') {
              assert.equal(dirname(dirname(artifact)), join(dir, 'exports'))
              rmSync(artifact)
            }
            if (sizes.has(engine)) assert.equal(bytes.length, sizes.get(engine))
            sizes.set(engine, bytes.length)
            if (i >= 0) samples[engine].push(ms)
          }
        }
      } finally {
        workers?.Exploratium.close()
        workers?.Sculta.close()
      }
      for (const engine of engines) {
        const times = samples[engine],
          sorted = [...times].sort((a, b) => a - b),
          mid = times.length / 2
        const medianMs = (sorted[mid - 1] + sorted[mid]) / 2
        console.error(count, mode, engine, sizes.get(engine), medianMs.toFixed(3))
        results.push({
          count,
          mode,
          engine,
          bytes: sizes.get(engine),
          responseBytes: responseBytes.get(engine),
          medianMs,
          times,
        })
      }
    }
  }
  console.log(JSON.stringify({ pin, node: process.version, results }, null, 2))
}

{
  assert(process.argv[2], 'Pass the pinned Sculta checkout with the release MCP executable')
  const dir = mkdtempSync(join(tmpdir(), 'exploratium-compare-'))
  try {
    await benchmark(resolve(process.argv[2]), dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
