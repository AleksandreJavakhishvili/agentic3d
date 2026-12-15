// Compare the complete spring transfer and per-axis audit across two builds.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { evaluate } from '../../src/scene.ts'
import { simulate, openPhysics } from '../../src/physics.ts'

if (!process.argv[2]) throw Error('Pass a trusted baseline studio checkout with its own compiled addon')
const prior = await import(pathToFileURL(resolve(process.argv[2], 'src/physics.ts')).href)
const load = (name) =>
  JSON.parse(readFileSync(new URL('../../examples/' + name + '.json', import.meta.url), 'utf8'))
function parallel(count, cable) {
  const scene = load('oscillator')
  scene.physics.dt = 0.01
  scene.physics.substeps = 2
  scene.physics.springs = Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      's' + i,
      {
        a: 'top',
        b: 'bob',
        stiffness: 1e6,
        damping: 10,
        restLength: i % 2 ? 21 : cable ? 21.75 : 23,
        tensionOnly: cable,
      },
    ]),
  )
  return scene
}
function driven(point) {
  const scene = load('oscillator')
  scene.animation = {
    duration: 1,
    tracks: [
      {
        target: 'parts.top.position',
        keys: [
          { time: 0, value: [0, 0, 30] },
          { time: 1, value: [4, 0, 40] },
        ],
      },
    ],
  }
  const p = scene.physics
  p.dt = 0.001
  p.substeps = 2
  p.gravity = [0, 0, -300]
  p.bodies.top.type = 'kinematic'
  p.forces = [{ target: 'bob', start: 1, end: 4, newtons: [1, 0, 0] }]
  Object.assign(p.springs.s, {
    mode: point ? 'point' : 'axial',
    restLength: point ? 0 : 20,
    anchorA: [0, 0.2, 0],
    anchorB: [0.8, 0, 0.1],
    damping: 5,
    integrator: 'implicit',
  })
  return scene
}

// Time ordinary ticks only. Alternate build order and reset outside the timer.
async function timings(frame) {
  const samples = [[], []]
  const ticks = 40
  for (let pass = 0; pass < 12; pass++) {
    for (const id of pass % 2 ? [1, 0] : [0, 1]) {
      const world = await (id ? openPhysics : prior.openPhysics)(frame)
      try {
        const start = performance.now()
        for (let i = 0; i < ticks; i++) world.step()
        const elapsed = performance.now() - start
        if (pass >= 3) samples[id].push(elapsed)
      } finally {
        world.free()
      }
    }
  }
  const [beforeMs, afterMs] = samples.map((values) => +values.sort((a, b) => a - b)[4].toFixed(3))
  return { ticks, beforeMs, afterMs }
}
for (const backend of ['native', 'rapier']) {
  for (const [name, source] of [
    ['oscillator', load('oscillator')],
    ['wave', load('pendulum-wave')],
    ['driven', driven(false)],
    ['point', driven(true)],
    ['sparse', parallel(3, false)],
    ['dense', parallel(128, false)],
    ['cables', parallel(128, true)],
  ]) {
    source.physics.backend = backend
    const frame = evaluate(source)
    const run = (api) => api.simulate(frame, 12, 1, { profile: true, energy: !source.animation })
    const a = await run(prior),
      b = await run({ simulate })
    assert.deepEqual(b.frames, a.frames, name + ' ' + backend + ' frames')
    assert.deepEqual(b.profile.springs, a.profile.springs, name + ' ' + backend + ' spring statistics')
    const audit = async (open) => {
      const world = await open(frame, { auditSprings: true })
      try {
        return Array.from({ length: 12 }, () => {
          world.step()
          const solve = world.springSolve(),
            transfers = world.springTransfers()
          assert.ok(solve && transfers?.length)
          return structuredClone({ solve, transfers })
        })
      } finally {
        world.free()
      }
    }
    assert.deepEqual(
      await audit(openPhysics),
      await audit(prior.openPhysics),
      name + ' ' + backend + ' transfer and axis observations',
    )
    const { sparseGroups, matrixFreeGroups, unresolvedGroups } = b.profile.springs
    if (name === 'dense' || name === 'cables') assert.ok(matrixFreeGroups > 0)
    if (name === 'sparse') assert.ok(sparseGroups > 0)
    console.log(
      JSON.stringify({
        backend,
        name,
        frames: b.frames.length,
        ...(process.argv.includes('--time') && (await timings(frame))),
        sparseGroups,
        matrixFreeGroups,
        unresolvedGroups,
      }),
    )
  }
}
