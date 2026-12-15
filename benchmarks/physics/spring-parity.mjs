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
for (const backend of ['native', 'rapier']) {
  for (const [name, source] of [
    ['oscillator', load('oscillator')],
    ['wave', load('pendulum-wave')],
    ['sparse', parallel(3, false)],
    ['dense', parallel(128, false)],
    ['cables', parallel(128, true)],
  ]) {
    source.physics.backend = backend
    const frame = evaluate(source)
    const run = (api) => api.simulate(frame, 12, 1, { profile: true, energy: true })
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
        sparseGroups,
        matrixFreeGroups,
        unresolvedGroups,
      }),
    )
  }
}
