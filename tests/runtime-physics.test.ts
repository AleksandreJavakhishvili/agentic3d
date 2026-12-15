import { rigidDefines } from '../src/portable/files.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import dial from '../examples/dial-catch.json' with { type: 'json' }
import oscillator from '../examples/oscillator.json' with { type: 'json' }
import example from '../examples/physics.json' with { type: 'json' }
import { openPhysics, simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

function fixture(backend: string, falling = false) {
  return evaluate({
    ...example,
    physics: {
      backend,
      dt: 0.01,
      gravity: falling ? [0, 0, -9810] : [0, 0, 0],
      bodies: {
        tray: { type: 'fixed', shape: 'box' },
        marble: {
          type: 'dynamic',
          shape: 'sphere',
          mass: 2,
          velocity: falling ? [0, 0, 0] : [100, 0, 0],
          angularVelocity: falling ? [0, 0, 0] : [0, 0, 2],
        },
      },
    },
  })
}

function close(actual: number[], expected: number[]) {
  assert.equal(actual.length, expected.length)
  actual.forEach((value, i) =>
    assert.ok(Math.abs(value - expected[i]) < 0.001, `${value} vs ${expected[i]}`),
  )
}

for (const backend of ['native', 'rapier']) {
  test(
    backend + ' applies physical impulses before first step and restores authored motion',
    async (t) => {
      const frame = fixture(backend)
      const original = structuredClone(frame)
      const w = await openPhysics(frame)
      t.after(() => w.free())
      const bake = await simulate(frame, 10, 1)
      assert.equal(w.backend, bake.backend)
      assert.equal(w.dt, 0.01)
      w.impulse('marble', [200, -400, 100])
      w.step()
      close(w.transforms().marble.slice(12, 15), [-38, -2, 50.5])
      w.impulse('marble', [-400, 400, -100])
      w.step()
      close(w.transforms().marble.slice(12, 15), [-38, -2, 50.5])
      w.reset('marble')
      assert.deepEqual(w.transforms(), bake.frames[0].transforms)
      for (const sample of bake.frames.slice(1)) {
        w.step()
        close(w.transforms().marble, sample.transforms.marble)
      }
      assert.deepEqual(frame, original)
    },
  )

  test(backend + ' freezes and resumes motion, including reset while disabled', async (t) => {
    const w = await openPhysics(fixture(backend))
    t.after(() => w.free())
    const initial = w.transforms()
    w.step()
    const moved = w.transforms()
    w.enable('marble', false)
    w.impulse('marble', [1000, 0, 0])
    for (let i = 0; i < 10; i++) w.step()
    assert.deepEqual(w.transforms(), moved)
    w.enable('marble', true)
    w.step()
    close(w.transforms().marble.slice(12, 15), [-38, 0, 50])
    w.enable('marble', false)
    w.reset('marble')
    w.step()
    assert.deepEqual(w.transforms(), initial)
    w.enable('marble', true)
    w.step()
    close(w.transforms().marble, moved.marble)
  })

  test(backend + ' drops stale contacts and removes and restores a fixed support', async (t) => {
    const w = await openPhysics(fixture(backend, true))
    t.after(() => w.free())
    function settle() {
      for (let i = 0; i < 300; i++) w.step()
      assert.deepEqual(w.contacts(), [['marble', 'tray']])
    }
    settle()
    w.contacts()[0][0] = 'edited'
    assert.deepEqual(w.contacts(), [['marble', 'tray']])
    w.enable('tray', false)
    assert.deepEqual(w.contacts(), [])
    for (let i = 0; i < 10; i++) w.step()
    assert.ok(w.transforms().marble[14] < 0)
    assert.deepEqual(w.contacts(), [])
    w.enable('tray', true)
    w.reset('marble')
    settle()
    w.reset('marble')
    assert.deepEqual(w.contacts(), [])
    settle()
    w.enable('marble', false)
    assert.deepEqual(w.contacts(), [])
    w.step()
    assert.deepEqual(w.contacts(), [])
    w.enable('marble', true)
    settle()
  })

  test(backend + ' excludes disabled dynamics from collision response', async (t) => {
    const frame = evaluate({
      ...example,
      parts: { ...example.parts, peer: { ...example.parts.marble, position: [-20, 0, 50] } },
      physics: {
        backend,
        dt: 0.01,
        gravity: [0, 0, 0],
        bodies: {
          marble: { type: 'dynamic', shape: 'sphere', velocity: [100, 0, 0] },
          peer: { type: 'dynamic', shape: 'sphere' },
        },
      },
    })
    const w = await openPhysics(frame)
    t.after(() => w.free())
    w.enable('peer', false)
    for (let i = 0; i < 40; i++) {
      w.step()
      assert.deepEqual(w.contacts(), [])
    }
    close(w.transforms().marble.slice(12, 15), [0, 0, 50])
    w.reset('marble')
    w.enable('peer', true)
    for (let i = 0; i < 40; i++) w.step()
    assert.ok(w.transforms().peer[12] > -10)
  })

  test(backend + ' rejects invalid operations and guards disposed worlds', async () => {
    const w = await openPhysics(fixture(backend))
    try {
      assert.throws(() => w.enable('absent', true), /Unknown/)
      assert.throws(() => w.reset('tray'), /dynamic/)
      assert.throws(() => w.impulse('tray', [1, 2, 3]), /dynamic/)
      assert.throws(() => w.impulse('marble', [1, NaN, 3]), /finite/)
    } finally {
      w.free()
    }
    w.free()
    assert.throws(() => w.step(), /freed/)
    assert.throws(() => w.transforms(), /freed/)
    assert.throws(() => w.contacts(), /freed/)
    assert.throws(() => w.reset('marble'), /freed/)
  })
}

test('native-only Vite game can run without bundling Rapier', async (t) => {
  const { build } = await import('vite')
  const result = await build({
    configFile: false,
    publicDir: false,
    envFile: false,
    logLevel: 'silent',
    define: await rigidDefines(true),
    build: {
      write: false,
      lib: {
        entry: fileURLToPath(new URL('../src/physics.ts', import.meta.url)),
        formats: ['iife'],
        name: 'Physics',
      },
    },
  })
  const bundle = Array.isArray(result) ? result[0] : result
  assert.ok('output' in bundle)
  assert.equal(bundle.output.length, 1)
  const [chunk] = bundle.output
  assert.equal(chunk.type, 'chunk')
  assert.ok(!Object.keys(chunk.modules).some((path) => path.includes('rapier')))
  const api = new Function(chunk.code + '\nreturn Physics')() as typeof import('../src/physics.js')
  const w = await api.openPhysics(fixture('native'))
  t.after(() => w.free())
  w.step()
  close(w.transforms().marble.slice(12, 15), [-39, 0, 50])
  const spring = evaluate({
    ...oscillator,
    physics: {
      ...oscillator.physics,
      backend: 'native',
      gravity: [0, 0, -300],
      substeps: 2,
      springs: { s: { ...oscillator.physics.springs.s, anchorB: [0.8, 0, 0], damping: 5 } },
    },
  })
  const options = { energy: true, profile: true }
  const expected = await simulate(spring, 12, 1, options)
  const offline = await api.simulate(spring, 12, 1, options)
  assert.deepEqual(offline.frames, expected.frames)
  assert.deepEqual(offline.profile!.springs, expected.profile!.springs)
  const mechanism = evaluate({ ...dial, physics: { ...dial.physics, backend: 'native' } })
  async function observe(open: typeof openPhysics) {
    const reactions: unknown[] = []
    const world = await open(mechanism, { onJointSolve: (sample) => reactions.push(sample) })
    try {
      for (let tick = 0; tick < 12; tick++) {
        if (tick === 0 || tick === 6) world.setMotorTarget('slide', tick === 0 ? 20 : 0)
        world.step()
      }
      assert.ok(reactions.length >= 12)
      return { reactions, transforms: world.transforms(), state: world.jointState() }
    } finally {
      world.free()
    }
  }
  assert.deepEqual(await observe(api.openPhysics), await observe(openPhysics))
  await assert.rejects(api.openPhysics(fixture('rapier')), /native physics only/)
})
