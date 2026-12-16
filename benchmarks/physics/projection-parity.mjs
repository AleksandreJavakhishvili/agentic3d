// Run the whole world twice. A separate process prevents cached native
// bindings from leaking into the simulated browser environment.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { rigidWasmFile } from '../../src/portable/files.ts'
import rotor from '../../examples/weighted-rotor.json' with { type: 'json' }

const wasm = process.argv.includes('--wasm')
if (wasm) globalThis.__AGENTIC3D_RIGID_WASM__ = readFileSync(rigidWasmFile, 'base64')
const { evaluate, openPhysics } = await import('../../src/sdk.ts')
const { conflictingMounts } = await import('../../examples/joint-stress.ts')
const { embeddedRigid } = await import('../../src/physics/rigid-runtime.ts')
assert.equal(!!embeddedRigid(), wasm)
const cases = [
  [rotor, 120],
  [conflictingMounts('axial'), 4],
  [conflictingMounts('angular'), 4],
]
const trace = []
for (const [scene, ticks] of cases) {
  const world = await openPhysics(evaluate(scene), { jointResiduals: true })
  try {
    for (let i = 0; i < ticks; i++) {
      world.step()
      trace.push([world.transforms(), world.jointState(), world.diagnostics()])
    }
    const stats = world.diagnostics()
    assert.ok(scene === rotor ? stats.jointDriftBlocks > 0 : stats.jointProjectionFallbacks > 0)
  } finally {
    world.free()
  }
}
if (wasm) process.stdout.write(JSON.stringify(trace))
else {
  const web = JSON.parse(
    execFileSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), '--wasm'], {
      maxBuffer: 16 * 1024 * 1024,
    }),
  )
  assert.equal(web.length, trace.length)
  for (const [i, row] of trace.entries())
    assert.deepEqual(web[i], JSON.parse(JSON.stringify(row)), 'projection replay tick ' + i)
  console.log(
    'Matched native and WebAssembly poses, joints and diagnostics across',
    trace.length,
    'ticks',
  )
}
