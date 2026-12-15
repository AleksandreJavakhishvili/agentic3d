// Supply a trusted studio checkout with the native addon built for that revision.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { payloadChain } from '../../examples/payload-chain.ts'
import { evaluate, openPhysics } from '../../src/sdk.ts'
if (!process.argv[2]) throw Error('Pass a baseline studio checkout')
const old = await import(pathToFileURL(resolve(process.argv[2], 'src/physics.ts')).href)
const hosts = [old.openPhysics, openPhysics]

for (const count of [4, 32]) {
  const { scene, names } = payloadChain(count)
  const frame = evaluate(scene)
  async function run(index, verify = false) {
    const trace = []
    const world = await hosts[index](frame, verify ? { onJointSolve: (s) => trace.push(s) } : {})
    try {
      const start = performance.now()
      for (let tick = 0; tick < 10; tick++) {
        if (tick === 9) world.setMotorTarget('shuttle', -32)
        world.step()
        if (verify) trace.push(structuredClone(names.map((n) => world.motion(n))))
      }
      const ms = performance.now() - start
      return { ms, trace, stats: world.diagnostics() }
    } finally {
      world.free()
    }
  }
  const before = await run(0, true),
    after = await run(1, true)
  assert.deepEqual(after.trace, before.trace)
  assert.deepEqual(after.stats, before.stats)
  assert.ok(after.stats.normalBlocks > 0)
  const samples = [[], []]
  for (let i = 0; i < 20; i++) {
    for (const index of i % 2 ? [1, 0] : [0, 1]) {
      const { ms } = await run(index)
      if (i >= 6) samples[index].push(ms)
    }
  }
  const [previous, current] = samples.map((values) => {
    values.sort((a, b) => a - b)
    return +((values[6] + values[7]) / 2).toFixed(3)
  })
  console.log(
    JSON.stringify({
      count,
      ticks: 10,
      normalBlocks: after.stats.normalBlocks,
      medianMs: { previous, current },
    }),
  )
}
