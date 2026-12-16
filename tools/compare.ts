import assert from 'node:assert/strict'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const pin = 'bdf85539a2b458ba50e2acd92ec8a15d3bbc048b'
type Engine = 'Agentic3D' | 'Source' | 'Sculta'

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
  return { parts, Agentic3D: JSON.stringify(scene), Sculta: script }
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
  const entry = process.env.AGENTIC3D_MCP_ENTRY
  const paired = process.argv[3] === '--paired' || process.argv[3] === '--paired-rss'
  if (paired) assert(entry, 'Set AGENTIC3D_MCP_ENTRY to the built server')
  const engines: Engine[] = paired ? ['Source', 'Sculta', 'Agentic3D'] : ['Agentic3D', 'Sculta']
  const source = [
    process.execPath,
    '--import',
    import.meta.resolve('tsx'),
    fileURLToPath(new URL('../src/mcp.ts', import.meta.url)),
  ]
  const args = {
    Source: source,
    Agentic3D: entry
      ? entry.endsWith('.mjs')
        ? [process.execPath, resolve(entry)]
        : [resolve(entry)]
      : source,
    Sculta: [join(repo, 'target/release/sculta-mcp'), '--root', dir],
  }
  const options = { cwd: dir, env: { ...process.env, AGENTIC3D_HOME: dir } }
  if (process.argv[3] === '--discovery') {
    const selected = ['compile_glb', 'inspect', 'edit', 'export']
    const listings = engines.map((engine) => {
      const [cmd, ...argv] = args[engine]
      if (engine === 'Agentic3D') argv.push('--compact', '--tools', selected.join(','))
      const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\n'
      const reply = JSON.parse(execFileSync(cmd, argv, { ...options, input, encoding: 'utf8' }))
      assert(!reply.result.nextCursor)
      const names: string[] = reply.result.tools.map((tool: { name: string }) => tool.name)
      const expected =
        engine === 'Agentic3D' ? [...selected, 'describe_input'] : ['eval', 'inspect', 'tx', 'export']
      assert.deepEqual([...names].sort(), expected.sort())
      const result = JSON.stringify(reply.result)
      const tokens = Number(
        execFileSync(
          'uv',
          [
            'run',
            '--no-project',
            '--with',
            'tiktoken==0.12.0',
            'python',
            '-c',
            'import sys,tiktoken; print(len(tiktoken.get_encoding("o200k_base").encode_ordinary(sys.stdin.read())))',
          ],
          { ...options, input: result, encoding: 'utf8' },
        ),
      )
      assert(Number.isSafeInteger(tokens) && tokens > 0)
      return { engine, names, bytes: Buffer.byteLength(result), tokens, result: reply.result }
    })
    console.log(
      JSON.stringify({ pin, node: process.version, entry, encoding: 'o200k_base', listings }, null, 2),
    )
    return
  }
  const rss = process.argv[3] === '--rss' || process.argv[3] === '--paired-rss'
  assert(rss || paired || !process.argv[3], 'Expected --rss, --discovery, --paired or --paired-rss')
  if (rss) assert.equal(process.platform, 'darwin', 'RSS requires macOS /usr/bin/time -l')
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
  for (const count of rss || paired ? [512] : [8, 64, 256, 512]) {
    const input = assembly(count)
    for (const mode of rss ? ['cold'] : ['cold', 'warm']) {
      const warm = mode === 'warm'
      const workers = warm ? new Map(engines.map((engine) => [engine, persistent(engine)])) : null
      const samples: Record<Engine, number[]> = { Agentic3D: [], Source: [], Sculta: [] }
      const responseBytes = new Map<Engine, number>()
      const sizes = new Map<Engine, number>()
      try {
        for (let i = warm ? -5 : 0; i < (warm ? 20 : 6); i++) {
          for (const engine of i % 2 ? [...engines].reverse() : engines) {
            const path = join(dir, engine + '.glb')
            rmSync(path, { force: true })
            const line =
              engine !== 'Sculta'
                ? request('compile_glb', { source: input.Agentic3D, shot: false })
                : request('eval', {
                    code: input[engine],
                    scene: true,
                    strict: false,
                    out: [path],
                  })
            if (workers && engine === 'Sculta')
              check(await workers.get('Sculta')!.call(request('tx', { action: 'reset' })))
            const [cmd, ...argv] = args[engine]
            let peakBytes = 0
            const start = rss ? 0 : performance.now()
            let reply: string
            if (workers) reply = await workers.get(engine)!.call(line)
            else {
              const r = spawnSync(rss ? '/usr/bin/time' : cmd, rss ? ['-l', cmd, ...argv] : argv, {
                ...options,
                input: line,
                encoding: 'utf8',
                timeout: 30000,
                maxBuffer: 8 * 1024 * 1024,
              })
              if (r.status !== 0) throw r.error ?? Error(r.stderr)
              if (rss) {
                const match = r.stderr.match(/^\s*(\d+)\s+maximum resident set size\s*$/m)
                assert(match, r.stderr)
                peakBytes = Number(match[1])
                assert(peakBytes > 0)
              }
              reply = r.stdout
            }
            const sample = rss ? peakBytes : performance.now() - start
            check(reply)
            responseBytes.set(engine, Buffer.byteLength(reply.trimEnd()))
            const artifact =
              engine === 'Sculta' ? path : JSON.parse(JSON.parse(reply).result.content[0].text).asset
            const bytes = readFileSync(artifact)
            if (engine !== 'Sculta') {
              const header = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
              assert.equal(header.asset.generator, 'Agentic3D')
            }
            await verify(bytes, input.parts)
            if (engine !== 'Sculta') {
              assert.equal(dirname(dirname(artifact)), join(dir, 'exports'))
              rmSync(artifact)
            }
            if (sizes.has(engine)) assert.equal(bytes.length, sizes.get(engine))
            sizes.set(engine, bytes.length)
            if (i >= 0) samples[engine].push(sample)
          }
        }
      } finally {
        workers?.forEach((worker) => worker.close())
      }
      for (const engine of engines) {
        const values = samples[engine],
          sorted = [...values].sort((a, b) => a - b),
          mid = values.length / 2
        const median = (sorted[mid - 1] + sorted[mid]) / 2
        console.error(
          count,
          mode,
          engine,
          sizes.get(engine),
          rss ? median + ' B peak RSS' : median.toFixed(3),
        )
        results.push({
          count,
          mode,
          engine,
          bytes: sizes.get(engine),
          responseBytes: responseBytes.get(engine),
          ...(rss
            ? { medianPeakRssBytes: median, peakRssBytes: values }
            : { medianMs: median, times: values }),
        })
      }
    }
  }
  console.log(JSON.stringify({ pin, node: process.version, entry, results }, null, 2))
}

{
  assert(process.argv[2], 'Pass the pinned Sculta checkout with the release MCP executable')
  const dir = mkdtempSync(join(tmpdir(), 'agentic3d-compare-'))
  try {
    await benchmark(resolve(process.argv[2]), dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
