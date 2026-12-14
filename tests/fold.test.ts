import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { measureFold } from '../benchmarks/cloth/fold.js'
import { foldScene } from '../examples/fold.js'
import { evaluate, openPhysics, openStudio } from '../src/sdk.js'
import { catchScene } from '../examples/catch.js'

test('the flap passes through its base only with self-contact disabled', async () => {
  const off = await measureFold(false)
  assert.ok(off.minimumMm < -5)
  assert.equal(off.firstContact, undefined)
  const on = await measureFold()
  assert.ok(on.minimumMm > 0.98 && on.minimumMm <= 1, JSON.stringify(on))
  assert.equal(on.firstContact, 10)
  assert.ok(Math.abs(on.finalMm - 1) < 0.01)
})

test('agent can author, observe and replay a self-contact without a fabricated pair', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', { base: 1, label: 'Fold', scene: foldScene() })
  const query = { revision, steps: 16, stride: 1 }
  const { frames } = await studio.call('simulate', query)
  assert.equal(frames[0].cloth!.ribbon.selfContact, false)
  assert.equal(frames.find((f) => f.cloth!.ribbon.selfContact)?.step, 10)
  assert.deepEqual(frames[10].contacts, [])
  assert.deepEqual((await studio.call('simulate', query)).frames, frames)
})

test('a stretched flat net has no false self-contact along its shared edges', async (t) => {
  const scene = catchScene()
  scene.physics!.backend = 'native'
  scene.physics!.bodies = {}
  const control = await openPhysics(evaluate(scene))
  t.after(() => control.free())
  scene.physics!.cloth!.net.selfCollision = true
  const w = await openPhysics(evaluate(scene))
  t.after(() => w.free())
  for (let i = 0; i < 20; i++) {
    w.step()
    control.step()
    assert.equal(w.clothState().net.selfContact, false)
    assert.deepEqual(w.clothPositions('net'), control.clothPositions('net'))
  }
})

test('Rapier rejects a requested native self-collision solve explicitly', () => {
  const scene = foldScene()
  scene.physics!.backend = 'rapier'
  assert.throws(() => evaluate(scene), /selfCollision requires native/)
})

test('studio and game break on self-contact between sparse samples', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const stop = { kind: 'selfContact' as const, entity: 'ribbon', phase: 'begin' as const }
  const scene = foldScene()
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', { select: [] })).revision,
    label: 'Fold',
    scene,
  })
  const result = await studio.call('simulate', { revision, steps: 50, stride: 50, stop })
  assert.deepEqual(result.breakpoint, { ...stop, tick: 10 })
  assert.equal(result.frames.at(-1)!.step, 10)
  const { revision: game } = await studio.call('replace', {
    base: revision,
    label: 'Fold game',
    scene: {
      ...scene,
      parts: { ...scene.parts, marble: { ...catchScene().parts!.marble, position: [80, 0, 80] } },
      physics: { ...scene.physics, bodies: catchScene().physics!.bodies },
      game: {
        mode: 'sandbox',
        player: 'marble',
        goal: 1,
        instructions: 'Observe the ribbon',
        entities: {},
        rules: [],
      },
    },
  })
  const trace = await studio.call('trace_game', {
    revision: game,
    inputs: [{ x: 0, y: 0, ticks: 50 }],
    stride: 50,
    watch: ['ribbon'],
    stop,
  })
  assert.deepEqual(trace.breakpoint, result.breakpoint)
  assert.equal(trace.samples.at(-1)!.objects.ribbon.cloth!.selfContact, true)
  await assert.rejects(
    studio.call('simulate', {
      revision: game,
      steps: 50,
      stride: 50,
      stop: { ...stop, entity: 'marble' },
    }),
    /selfCollision/,
  )
})

test('crossing edges within one mesh invalidate the cache on approach and release', async () => {
  const { Vector3 } = await import('three')
  const { collisionMesh, sheetContacts } = await import('../src/physics/sheet-contact.js')
  const points = [
    [-10, -1, 0],
    [10, 0, 0],
    [-10, 1, 0],
    [-1, -10, 6],
    [0, 10, 6],
    [1, -10, 6],
  ].map(([x, y, z]) => {
    const p = new Vector3(x, y, z)
    return { x: p, old: p.clone(), v: new Vector3(), w: 1 }
  })
  const mesh = collisionMesh(points, new Uint32Array([0, 1, 2, 3, 4, 5]), 'strips', true)
  const collide = sheetContacts()
  function approach(z: number) {
    for (const p of points.slice(3)) p.old.z = p.x.z = z
    return collide(mesh, mesh, 1, 0)
  }
  assert.equal(approach(6), false)
  assert.equal(approach(1.1), false)
  assert.equal(approach(0.9), true)
  assert.ok(points[1].x.z < 0 && points[4].x.z > 0.9)
  assert.ok(Math.abs(points.reduce((sum, p) => sum + p.x.z, 0) - 2.7) < 1e-8)
  assert.equal(approach(5), false)
})
