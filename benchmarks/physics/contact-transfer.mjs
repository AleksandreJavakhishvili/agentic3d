// Compare two trusted host bindings against the same compiled Rust solver.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Vector3 } from 'three'
import { sphere } from '../../verification/central.ts'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { rigidWasmFile } from '../../src/portable/files.ts'

if (!process.argv[2]) throw Error('Pass a trusted studio checkout from 9bcffce')
// Keep V8 feedback for two copies of the same hot functions independent.
if (!process.argv[3]) {
  for (const platform of ['native', 'wasm']) {
    const runs = [[], []]
    for (let i = 0; i < 4; i++) {
      for (const index of i % 2 ? [1, 0] : [0, 1]) {
        const path = index ? '.' : process.argv[2]
        const records = execFileSync(
          process.execPath,
          ['--import', 'tsx', process.argv[1], path, platform],
          { encoding: 'utf8' },
        )
        runs[index].push(JSON.parse(records))
      }
    }
    for (const [i, { count, limit, digest, repetitions }] of runs[0][0].entries()) {
      const [before, after] = runs.map((group) => {
        const times = group
          .flatMap((run) => {
            assert.equal(run[i].digest, digest)
            return run[i].samples
          })
          .sort((a, b) => a - b)
        const middle = times.length / 2
        return Number(((times[middle - 1] + times[middle]) / 2).toFixed(3))
      })
      const state = 4 * count + 6 * (count + 1)
      console.log(
        JSON.stringify({
          platform,
          count,
          limit,
          repetitions,
          previousCopyBytes: platform === 'native' ? 0 : 8 * (5 + 66 * count + 2 * state),
          medianUs: { before, after },
        }),
      )
    }
  }
  process.exit(0)
}
const { constraint } = await import(
  pathToFileURL(resolve(process.argv[2], 'src/physics/impulse.ts')).href
)
const { contactRelaxation } = await import(
  pathToFileURL(resolve(process.argv[2], 'src/physics/relax.ts')).href
)
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const solve = contactRelaxation(process.argv[3] === 'native' ? undefined : wasm)
const report = []
for (const count of [16, 128, 512]) {
  const bodies = Array.from({ length: count + 1 }, () => sphere(1, 0))
  const axis = new Vector3(1, 0.23, -0.1).normalize()
  const rows = bodies
    .slice(0, count)
    .map((b, i) => constraint(b, bodies[i + 1], new Vector3(), axis, 0.45, 0, 0))
  for (const limit of [1, 32]) {
    const repetitions = Math.ceil(16000 / count / Math.sqrt(limit))
    function trial() {
      const stats = { velocityPasses: 0 }
      const start = performance.now()
      for (let i = 0; i < repetitions; i++) {
        for (const { normal, u, v } of rows) {
          normal.seedApplied(0)
          u.seedApplied(0)
          v.seedApplied(0)
        }
        for (const [j, body] of bodies.entries()) {
          body.velocity.set(j, Math.sin(j), 0)
          body.spin.set(0, 0, 0)
        }
        solve(rows, limit, stats)
      }
      const us = ((performance.now() - start) * 1000) / repetitions
      const result = [
        stats.velocityPasses,
        ...rows.flatMap((r) => [r.normal.total(), r.u.total(), r.v.total()]),
        ...bodies.flatMap((b) => [...b.velocity.toArray(), ...b.spin.toArray()]),
      ]
      return { us, result }
    }
    const samples = []
    const hash = createHash('sha256')
    for (let i = 0; i < 24; i++) {
      const { us, result } = trial()
      hash.update(new Float64Array(result))
      if (i >= 5) samples.push(us)
    }
    report.push({ count, limit, repetitions, digest: hash.digest('hex'), samples })
  }
}
console.log(JSON.stringify(report))
