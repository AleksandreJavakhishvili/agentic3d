// Optional trusted pre-dispatch studio checkout with matching compiled addon.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { payloadChain } from '../../examples/payload-chain.ts'
import { evaluate } from '../../src/scene.ts'
import { openPhysics } from '../../src/physics.ts'

const prior = process.argv.slice(2).find((arg) => arg !== '--recovery')
const old = prior
  ? (await import(pathToFileURL(resolve(prior, 'src/physics.ts')).href)).openPhysics
  : undefined
const load = (name) =>
  JSON.parse(readFileSync(new URL('../../examples/' + name + '.json', import.meta.url), 'utf8'))
function lanes(n) {
  const base = load('physics')
  const parts = {},
    bodies = {}
  for (let i = 0; i < n; i++) {
    for (const moving of [false, true]) {
      const name = (moving ? 'moving' : 'fixed') + i
      const shape = ['box', 'sphere', 'cylinder'][(moving ? Math.floor(i / 3) : i) % 3]
      parts[name] = {
        shape,
        material: 'brass',
        dimensions: [2, 2, 2],
        position: [i * 5, 0, moving ? 2 : 0],
      }
      bodies[name] = { shape, type: moving ? 'dynamic' : 'fixed', restitution: 0, friction: 0 }
    }
  }
  return {
    ...base,
    parts,
    physics: { backend: 'native', gravity: [0, 0, -10], dt: 1 / 120, substeps: 1, bodies },
  }
}
async function compare(name, scene, steps, timed = false, probe) {
  scene.physics.backend = 'native'
  const frame = evaluate(scene)
  const world = await openPhysics(frame)
  const reference = old ? await old(frame) : undefined
  try {
    let contacts = 0
    for (let i = 0; i < steps; i++) {
      const impact = world.step(probe)
      if (reference) assert.deepEqual(impact, reference.step(probe), name + ' impact at ' + i)
      if (probe && !i) assert.ok(impact)
      contacts += world.contacts().length
      if (reference) {
        assert.deepEqual(world.contacts(), reference.contacts(), name + ' contacts at ' + i)
        assert.deepEqual(world.transforms(), reference.transforms(), name + ' transforms at ' + i)
        assert.deepEqual(world.diagnostics(), reference.diagnostics(), name + ' diagnostics at ' + i)
      }
    }
    const report = {
      name,
      steps,
      contacts,
      normalBlocks: world.diagnostics().normalBlocks,
      frictionBlocks: world.diagnostics().frictionBlocks,
      velocityLimitHits: world.diagnostics().velocityLimitHits,
      ...(probe && {
        splits: ['sphereSplits', 'boxSplits', 'cylinderSplits'].map((k) => world.diagnostics()[k]),
      }),
      compared: !!reference,
    }
    if (timed) {
      const runs = reference
        ? [
            ['currentMs', world],
            ['previousMs', reference],
          ]
        : [['currentMs', world]]
      const times = { currentMs: [], previousMs: [] }
      for (let i = 0; i < 9; i++) {
        for (const [key, w] of runs) {
          const start = performance.now()
          for (let tick = 0; tick < 50; tick++) w.step()
          if (i >= 2) times[key].push(performance.now() - start)
        }
        runs.reverse()
      }
      for (const [key] of runs) report[key] = times[key].sort((a, b) => a - b)[3]
      if (reference) assert.deepEqual(world.transforms(), reference.transforms())
    }
    console.log(JSON.stringify(report))
    return report
  } finally {
    world.free()
    reference?.free()
  }
}
for (const name of [
  'contact-stress',
  'ring-drop',
  'guided-payload',
  'return-trip',
  'counterweight',
  'twin-impact',
  'tempo',
  'skywell',
])
  await compare(name, load(name), 64)
for (const n of [9, 90]) await compare('lanes-' + n, lanes(n), 20, true)

// Each two-part moving body starts just above a pair of independent supports.
const pairs = lanes(90)
for (let i = 0; i < 90; i += 2) {
  const root = 'moving' + i,
    child = 'moving' + (i + 1)
  const body = pairs.physics.bodies[root]
  body.compound = { [child]: pairs.physics.bodies[child].shape }
  body.velocity = [0, 0, -20]
  body.restitutionCurve = [
    { speedMmS: 0, restitution: 0 },
    { speedMmS: 40, restitution: 0.8 },
  ]
  pairs.parts[root].position[2] = 2.1
  pairs.parts[child].parent = root
  pairs.parts[child].position = [5, 0, 0]
  delete pairs.physics.bodies[child]
}
assert.ok((await compare('compound-curves', pairs, 40, true)).contacts)
for (const reverse of [false, true]) {
  const { scene } = payloadChain(32, reverse)
  const result = await compare(reverse ? 'payload-reverse' : 'payload-forward', scene, 9, true)
  assert.ok(result.normalBlocks > 0)
}

// Three independent grazes in a single cell. Probe the last one to check
// reconstruction of the absolute impact time after two earlier splits.
const grazes = load('glancing')
for (const shape of ['box', 'cylinder']) {
  const box = shape === 'box',
    z = box ? 5 : 10
  for (const key of ['left', 'right']) {
    const moving = key === 'left',
      id = shape + key
    const position = moving ? (box ? [1.94, 2.04, z] : [-0.22, 1.999, z]) : [0, 0, z]
    grazes.parts[id] = { ...grazes.parts[key], shape, position }
    grazes.physics.bodies[id] = {
      ...grazes.physics.bodies[key],
      shape,
      ...(moving && box ? { velocity: [12, -12, 0] } : {}),
    }
  }
}
const multi = await compare('three-grazes', grazes, 3, false, ['cylinderleft', 'cylinderright'])
assert.deepEqual(multi.splits, [1, 1, 1])

// Different surface pairs in the same page, with tangential slip. The probe
// compares the per-point impact receipt as well as the final body motion.
const sliding = lanes(90)
for (let i = 0; i < 90; i++) {
  const { bodies } = sliding.physics
  bodies['fixed' + i].friction = [0, 0.25, 1.25][i % 3]
  bodies['moving' + i].friction = [0.125, 0.75, 1.5][Math.floor(i / 3) % 3]
  bodies['moving' + i].velocity = [0, 0.5, -1]
}
assert.ok((await compare('mixed-friction', sliding, 20, false, ['moving4', 'fixed4'])).contacts)

// Exercise both the bordered correction and a physically inconsistent
// island. Compare every tick, including the failed convergence diagnostics.
if (process.argv.includes('--recovery')) {
  const { bentScenes } = await import('../../verification/bent.ts')
  const { incompatibleSupports } = await import('../../examples/incompatible-supports.ts')
  for (const spin of [0, 100]) {
    for (const { p, q, m, scene } of bentScenes(spin)) {
      const result = await compare(`bend-${p}-${q}-${m}-${spin}`, scene, 3)
      assert.equal(result.frictionBlocks, 1)
      assert.equal(result.velocityLimitHits, 0)
    }
  }
  const conflict = await compare('incompatible-supports', incompatibleSupports, 3)
  assert.ok(conflict.velocityLimitHits > 0)
}
