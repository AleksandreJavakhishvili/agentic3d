import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { sphere } from '../../verification/central.ts'
import { constraint } from '../../src/physics/impulse.ts'
import { contactRelaxation } from '../../src/physics/relax.ts'
import { rigidWasmFile } from '../../src/portable/files.ts'

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const solvers = {
  scalar(rows, limit, stats) {
    for (let pass = 0; pass < limit; pass++) {
      let delta = 0
      for (const row of rows) delta = Math.max(delta, row())
      stats.velocityPasses++
      if (delta < 1e-11) break
    }
  },
  native: contactRelaxation(),
  wasm: contactRelaxation(wasm),
}
// Include packing and reading back every velocity. Each contact shares a
// body with its neighbor, so long chains exercise the entire pass budget.
for (const geometry of ['axial', 'oblique'])
  for (const n of [1, 16, 128]) {
    const axis = geometry === 'axial' ? new Vector3(1, 0, 0) : new Vector3(1, 0.23, -0.1).normalize()
    const bodies = Array.from({ length: n + 1 }, () => sphere(1, 0))
    const rows = bodies
      .slice(0, n)
      .map((b, i) => constraint(b, bodies[i + 1], new Vector3(), axis, 0.45, 0, 0))
    let expected
    const medianMicroseconds = {}
    for (const [name, solve] of Object.entries(solvers)) {
      const times = []
      for (let t = 0; t < 350; t++) {
        for (const { normal, u, v } of rows) {
          normal.seedApplied(0)
          u.seedApplied(0)
          v.seedApplied(0)
        }
        for (const [i, b] of bodies.entries()) {
          b.velocity.set(i, Math.sin(i), 0)
          b.spin.set(0, 0, 0)
        }
        const stats = { velocityPasses: 0 }
        const start = performance.now()
        solve(rows, 32, stats)
        const elapsed = performance.now() - start
        if (t >= 100) times.push(elapsed * 1000)
        if (t === 349) {
          const result = [
            stats.velocityPasses,
            ...bodies.flatMap((b) => [...b.velocity.toArray(), ...b.spin.toArray()]),
          ]
          expected ??= result
          result.forEach((x, i) => assert.ok(Math.abs(x - expected[i]) < 1e-9))
        }
      }
      medianMicroseconds[name] = +times.sort((a, b) => a - b)[125].toFixed(2)
    }
    console.log(JSON.stringify({ geometry, count: n, passes: expected[0], medianMicroseconds }))
  }
