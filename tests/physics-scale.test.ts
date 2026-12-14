import assert from 'node:assert/strict'
import test from 'node:test'
import example from '../examples/physics.json' with { type: 'json' }
import { openPhysics, simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

const groups = [2, 0, 3, 1]
const lanes = 14

function scene(indices: number[], crossing = false) {
  const parts: Record<string, unknown> = {}
  const bodies: Record<string, unknown> = {}
  function add(
    name: string,
    shape: string,
    position: number[],
    dimensions: number[],
    rotation: number[],
    speed: number,
  ) {
    parts[name] = { shape, position, dimensions, rotation, material: 'brass' }
    bodies[name] = {
      shape,
      restitution: 1,
      friction: 0,
      ...(speed ? { type: 'dynamic', velocity: [0, speed, 0], ccd: true } : { type: 'fixed' }),
    }
  }

  for (const group of indices) {
    const x = (group % 2 ? -1 : 1) * 500
    const y = (group < 2 ? -1 : 1) * 500
    for (let i = 0; i < lanes; i++) {
      const id = group + '_' + i
      const z = (i - 7) * 32
      const shape = ['sphere', 'box', 'cylinder'][i % 3]
      const sphere = shape === 'sphere'
      // Hit near the rotated end, outside the unrotated box or cylinder's X extent.
      const offset = sphere ? 0 : 6
      const rotation = shape === 'box' ? [0, 0, 75] : [0, 75, 0]
      const dimensions = sphere ? [4, 4, 4] : shape === 'box' ? [4, 18, 4] : [4, 4, 18]
      add('target' + id, shape, [x, y, z], dimensions, rotation, i % 2 ? -50 : 0)
      add('ball' + id, 'sphere', [x + offset, y - 7, z], [4, 4, 4], [0, 0, 0], i % 2 ? 0 : 50)
    }
  }
  if (crossing) {
    for (const sign of [-1, 1]) {
      add(sign < 0 ? 'left' : 'right', 'sphere', [0, sign * 6, 0], [4, 4, 4], [0, 0, 0], -sign * 1200)
    }
  }
  return evaluate({
    ...example,
    parts,
    physics: { backend: 'native', gravity: [0, 0, 0], dt: 0.01, bodies },
  })
}

test('native 112-body simulation matches isolated groups at every tick', async () => {
  const steps = 12
  const { frames } = await simulate(scene(groups), steps, 1)
  const isolated = await Promise.all(groups.map((group) => simulate(scene([group]), steps, 1)))
  const hits = new Set<string>()
  for (const { step, transforms, contacts } of frames) {
    const samples = isolated.map((run) => run.frames[step])
    assert.deepEqual(transforms, Object.assign({}, ...samples.map((sample) => sample.transforms)))
    const expected = samples.flatMap((sample) => sample.contacts).sort()
    assert.deepEqual(contacts, expected)
    for (const [a, b] of contacts) hits.add(a + ',' + b)
  }
  for (const group of groups) {
    for (let i = 0; i < lanes; i++) {
      const id = group + '_' + i
      assert.ok(hits.has('ball' + id + ',target' + id), 'missing collision in lane ' + id)
    }
  }
})

test('native crowded world removes disabled colliders and restores reset bodies', async (t) => {
  const world = await openPhysics(scene(groups))
  t.after(() => world.free())
  const ball = 'ball0_0'
  const target = 'target0_0'
  const initial = world.transforms()[ball]
  const touching = () => world.contacts().some(([a, b]) => a === ball && b === target)
  function advance() {
    for (let i = 0; i < 8; i++) {
      world.step()
      if (touching()) return true
    }
    return false
  }

  assert.ok(advance())
  const otherContacts = world.contacts().filter(([a]) => a !== ball)
  assert.ok(otherContacts.length > 0)
  world.enable(target, false)
  assert.deepEqual(world.contacts(), otherContacts)
  world.reset(ball)
  assert.ok(!advance())
  assert.equal(world.transforms()[ball][13], initial[13] + 4)

  world.enable(ball, false)
  world.enable(target, true)
  world.step()
  assert.ok(!touching())
  world.reset(ball)
  assert.ok(!advance())
  assert.deepEqual(world.transforms()[ball], initial)
  world.enable(ball, true)
  assert.ok(advance())
  world.reset(ball)
  assert.ok(!touching())
  assert.ok(advance())
})

test('native CCD catches a fast moving pair crossing in one tick among distant bodies', async () => {
  const { frames } = await simulate(scene(groups, true), 1, 1)
  const { contacts, transforms } = frames[1]
  assert.deepEqual(contacts, [['left', 'right']])
  assert.ok(transforms.left[13] < frames[0].transforms.left[13])
  assert.ok(transforms.right[13] > frames[0].transforms.right[13])
})

for (const backend of ['native', 'rapier'] as const) {
  test(backend + ' profile counts unsampled contacts without changing playback', async () => {
    const frame = scene(groups, true)
    frame.scene.physics!.backend = backend
    const plain = await simulate(frame, 12, 1)
    assert.ok(!('profile' in plain))
    const { frames, profile } = await simulate(frame, 12, 12, { profile: true })
    assert.deepEqual(frames, [plain.frames[0], plain.frames[12]])
    const counts = plain.frames.slice(1).map((f) => f.contacts.length)
    assert.ok(profile && profile.stepMs >= 0 && profile.setupMs >= 0)
    assert.ok(profile.ticksWithContacts > 0)
    assert.equal(profile.ticksWithContacts, counts.filter(Boolean).length)
    assert.equal(
      profile.contactPairTicks,
      counts.reduce((a, b) => a + b, 0),
    )
    assert.equal(profile.peakPairs, Math.max(...counts))
    if (backend === 'native') {
      const d = profile.diagnostics
      assert.ok(d && d.substeps > 12 && d.sweepPasses >= d.substeps && d.directPasses === 0)
      assert.ok(d.narrowPhaseTests > 0 && d.pairChecks < 112 * d.sweepPasses)
    } else assert.equal(profile.diagnostics, null)
  })
}
