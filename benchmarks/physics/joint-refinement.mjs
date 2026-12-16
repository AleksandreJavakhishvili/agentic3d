// Supply a trusted studio checkout with the native addon built for that revision.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { payloadChain } from '../../examples/payload-chain.ts'
import { evaluate, openPhysics } from '../../src/sdk.ts'
if (!process.argv[2]) throw Error('Pass a baseline studio checkout')
const old = await import(pathToFileURL(resolve(process.argv[2], 'src/physics.ts')).href)
const hosts = [old.openPhysics, openPhysics]

async function medians(run) {
  const samples = [[], []]
  for (let i = 0; i < 20; i++) {
    for (const index of i % 2 ? [1, 0] : [0, 1]) {
      const { ms } = await run(index)
      if (i >= 6) samples[index].push(ms)
    }
  }
  return samples.map((values) => {
    values.sort((a, b) => a - b)
    return +((values[6] + values[7]) / 2).toFixed(3)
  })
}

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
  const [previous, current] = await medians(run)
  console.log(
    JSON.stringify({
      count,
      ticks: 10,
      normalBlocks: after.stats.normalBlocks,
      medianMs: { previous, current },
    }),
  )
}

// A moving, tilted frame exercises mount geometry outside the carriage's
// axis-aligned case. Include the full per-substep reaction record.
const { default: scene } = await import('../../examples/glancing.json', { with: { type: 'json' } })
for (const type of ['ball', 'fixed', 'hinge', 'slider']) {
  const driven = type === 'hinge' || type === 'slider'
  const frame = evaluate({
    ...scene,
    parts: {
      base: {
        shape: 'box',
        material: 'blue',
        dimensions: [2, 4, 6],
        position: [-8, 1, 0],
        rotation: [10, 20, 35],
      },
      link: {
        shape: 'box',
        material: 'amber',
        dimensions: [8, 2, 5],
        position: [5, 0, 1],
        rotation: [-10, 35, 25],
      },
    },
    physics: {
      backend: 'native',
      dt: 1 / 120,
      substeps: 2,
      gravity: [0, 0, -100],
      bodies: {
        base: { type: 'dynamic', shape: 'box', mass: 3, angularVelocity: [0.1, 0.4, -0.7] },
        link: { type: 'dynamic', shape: 'box', mass: 2 },
      },
      joints: {
        mount: {
          type,
          a: 'base',
          b: 'link',
          anchorA: [2, 1, -1],
          ...(driven && { axis: [1, 2, 3], motor: { velocity: 0.5, damping: 30, maxEffort: 500 } }),
        },
      },
    },
  })
  const samples = [[], []]
  const worlds = []
  try {
    for (const [i, open] of hosts.entries())
      worlds.push(await open(frame, { onJointSolve: (s) => samples[i].push(s) }))
    for (let tick = 0; tick < 60; tick++) {
      for (const w of worlds) {
        if (driven && tick === 30) w.setMotorTarget('mount', -0.5)
        w.step()
      }
      assert.deepEqual(worlds[1].transforms(), worlds[0].transforms(), type + ' pose at tick ' + tick)
      assert.deepEqual(worlds[1].jointState(), worlds[0].jointState(), type + ' joint at tick ' + tick)
    }
    assert.ok(samples[0].length >= 60)
    assert.deepEqual(samples[1], samples[0], type + ' reactions')
    console.log(JSON.stringify({ type, ticks: 60, reactions: samples[0].length }))
  } finally {
    for (const w of worlds) w.free()
  }
}

// Check the paths that resume after coupled drift and pose solves, including
// genuinely incompatible anchors that exhaust the projection pass budget.
if (process.argv.includes('--projection')) {
  const { conflictingMounts } = await import('../../examples/joint-stress.ts')
  const { default: rotor } = await import('../../examples/weighted-rotor.json', {
    with: { type: 'json' },
  })
  for (const kind of ['rotor', 'linear', 'angular', 'axial']) {
    const frame = evaluate(kind === 'rotor' ? rotor : conflictingMounts(kind))
    const ticks = kind === 'rotor' ? 120 : 4
    const worlds = []
    try {
      for (const open of hosts) worlds.push(await open(frame, { jointResiduals: true }))
      for (let tick = 1; tick <= ticks; tick++) {
        for (const w of worlds) w.step()
        for (const method of ['transforms', 'jointState', 'diagnostics']) {
          assert.deepEqual(
            worlds[1][method](),
            worlds[0][method](),
            kind + ' ' + method + ' tick ' + tick,
          )
        }
      }
      const { jointDriftBlocks, jointProjectionLimitHits } = worlds[1].diagnostics()
      assert.ok(kind === 'rotor' ? jointDriftBlocks > 0 : jointProjectionLimitHits > 0)
      let medianMs
      if (kind === 'rotor') {
        const [previous, current] = await medians(async (index) => {
          const trial = await hosts[index](frame)
          try {
            const start = performance.now()
            for (let i = 0; i < ticks; i++) trial.step()
            const ms = performance.now() - start
            assert.equal(trial.diagnostics().jointDriftBlocks, jointDriftBlocks)
            return { ms }
          } finally {
            trial.free()
          }
        })
        medianMs = { previous, current }
      }
      console.log(JSON.stringify({ kind, ticks, jointDriftBlocks, jointProjectionLimitHits, medianMs }))
    } finally {
      for (const w of worlds) w.free()
    }
  }
}
