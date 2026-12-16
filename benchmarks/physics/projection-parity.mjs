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
const { conflictingMounts, jointImpact } = await import('../../examples/joint-stress.ts')
const { embeddedRigid } = await import('../../src/physics/rigid-runtime.ts')
assert.equal(!!embeddedRigid(), wasm)
const { payloadChain } = await import('../../examples/payload-chain.ts')
const carriage = payloadChain(8, true).scene
const impact = jointImpact({
  friction: 0.5,
  restitution: 0.5,
  sideSpeed: -30,
  ballMass: 1,
  linkMass: 0.001,
})
const cases = [
  [impact, 1],
  [carriage, 10],
  [rotor, 120],
  [conflictingMounts('axial'), 4],
  [conflictingMounts('angular'), 4],
]
const trace = []
for (const [scene, ticks] of cases) {
  const reactions = []
  const world = await openPhysics(evaluate(scene), {
    jointResiduals: true,
    ...((scene === carriage || scene === impact) && {
      onJointSolve: (sample) => reactions.push(sample),
    }),
  })
  try {
    for (let i = 0; i < ticks; i++) {
      if (scene === carriage && i === 9) world.setMotorTarget('shuttle', -32)
      world.step()
      trace.push([world.transforms(), world.jointState(), world.diagnostics(), reactions.splice(0)])
    }
    const stats = world.diagnostics()
    if (scene === impact) {
      assert.ok(stats.frictionBlocks > 0)
      assert.ok(trace.at(-1)[3].length > 0)
    } else if (scene === carriage) {
      assert.ok(stats.normalBlocks > 0)
      assert.ok(trace.at(-1)[3].length > 0)
    } else assert.ok(scene === rotor ? stats.jointDriftBlocks > 0 : stats.jointProjectionFallbacks > 0)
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
