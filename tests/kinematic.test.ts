import assert from 'node:assert/strict'
import test from 'node:test'
import example from '../examples/physics.json' with { type: 'json' }
import { motionFrames } from '../src/motion.js'
import { openPhysics, simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

function fixture(backend: string, shape: 'box' | 'cylinder') {
  return evaluate({
    ...example,
    parts: {
      platform: {
        shape,
        material: 'slate',
        dimensions: [20, 20, 10],
        position: [80, 40, 20],
        rotation: [0, 0, -45],
      },
      marker: {
        parent: 'platform',
        shape: 'box',
        material: 'rim',
        dimensions: [2, 2, 2],
        position: [8, 0, 6],
      },
      ball: { ...example.parts.marble, position: [0, 0, 0] },
    },
    physics: {
      backend,
      dt: 0.01,
      gravity: [0, 0, 0],
      bodies: {
        platform: { type: 'kinematic', shape },
        ball: { type: 'dynamic', shape: 'sphere' },
      },
    },
    animation: {
      duration: 0.8,
      tracks: [
        {
          target: 'parts.platform.position',
          keys: [
            { time: 0, value: [-30, 0, 0] },
            { time: 0.4, value: [10, 0, 0] },
          ],
        },
        {
          target: 'parts.platform.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 0.4, value: [0, 0, 0] },
            { time: 0.8, value: [0, 0, 90] },
          ],
        },
      ],
    },
  })
}

function close(actual: number[], expected: number[]) {
  assert.equal(actual.length, expected.length)
  expected.forEach((value, i) =>
    assert.ok(Math.abs(actual[i] - value) < 0.001, `index ${i}: expected ${value}, got ${actual[i]}`),
  )
}

function checkPlatform(matrix: number[], x: number, degrees: number) {
  close(matrix.slice(12, 15), [x, 0, 0])
  const angle = (degrees * Math.PI) / 180
  close(matrix.slice(0, 3), [20 * Math.cos(angle), 20 * Math.sin(angle), 0])
}

function checkPush(ball: number[]) {
  // The leading face ends at x=20 and the ball has radius 6 mm.
  assert.ok(ball[12] > 24, `expected the platform to push the ball clear, got x=${ball[12]}`)
}

for (const backend of ['native', 'rapier']) {
  for (const shape of ['box', 'cylinder'] as const) {
    const label = `${backend} kinematic ${shape}`

    test(
      label + ' starts at the first keys, rejects impulses and pushes a stationary ball',
      async (t) => {
        const world = await openPhysics(fixture(backend, shape))
        t.after(() => world.free())
        checkPlatform(world.transforms().platform, -30, 0)
        assert.throws(() => world.impulse('platform', [100, 0, 0]), /dynamic/i)
        let contacted = false
        for (let step = 1; step <= 40; step++) {
          world.step()
          if (step === 10) {
            checkPlatform(world.transforms().platform, -20, 0)
            close(world.transforms().ball.slice(12, 15), [0, 0, 0])
          }
          if (world.contacts().some(([a, b]) => a === 'ball' && b === 'platform')) contacted = true
        }
        assert.ok(contacted, 'expected a ball-platform contact during translation')
        checkPlatform(world.transforms().platform, 10, 0)
        checkPush(world.transforms().ball)
        for (let i = 0; i < 40; i++) world.step()
        checkPlatform(world.transforms().platform, 10, 90)
      },
    )

    test(label + ' simulation records the push and interpolated rotation', async () => {
      const { frames } = await simulate(fixture(backend, shape), 80, 1)
      checkPlatform(frames[0].transforms.platform, -30, 0)
      checkPlatform(frames[20].transforms.platform, -10, 0)
      assert.ok(
        frames
          .slice(1, 41)
          .some(({ contacts }) => contacts.some(([a, b]) => a === 'ball' && b === 'platform')),
      )
      checkPush(frames[40].transforms.ball)
      checkPlatform(frames[60].transforms.platform, 10, 45)
      checkPlatform(frames[80].transforms.platform, 10, 90)
    })

    test(
      label + ' motionFrames carries an offset decoration through translation and rotation',
      async () => {
        const { scene } = fixture(backend, shape)
        const frames = []
        for await (const { model } of motionFrames(scene, [0, 0.4, 0.8])) frames.push(model.objects)
        const [start, moved, turned] = frames
        close(start.marker.matrix.slice(12, 15), [-22, 0, 6])
        close(moved.marker.matrix.slice(12, 15), [18, 0, 6])
        checkPush(moved.ball.matrix)
        checkPlatform(turned.platform.matrix, 10, 90)
        close(turned.marker.matrix.slice(12, 15), [10, 8, 6])
      },
    )
  }
}

for (const backend of ['native', 'rapier']) {
  test(backend + ' disabled platforms continue their path without touching a ball', async (t) => {
    const w = await openPhysics(fixture(backend, 'box'))
    t.after(() => w.free())
    w.enable('platform', false)
    for (let i = 0; i < 40; i++) w.step()
    assert.deepEqual(w.contacts(), [])
    checkPlatform(w.transforms().platform, 10, 0)
    close(w.transforms().ball.slice(12, 15), [0, 0, 0])
  })
  test(backend + ' a rotating beam transfers momentum to a sphere', async () => {
    const { scene } = fixture(backend, 'box')
    scene.parts!.platform.dimensions = [60, 2, 8]
    scene.parts!.platform.position = [0, 0, 0]
    scene.parts!.ball.position = [18, 12, 0]
    scene.animation!.tracks.shift()
    const { frames } = await simulate(evaluate(scene), 80, 1)
    assert.ok(frames.some((f) => f.contacts.length > 0))
    assert.ok(frames.at(-1)!.transforms.ball[13] > 16)
  })
}
test('kinematic parts require transform tracks and can inherit an animated parent', async () => {
  const { scene } = fixture('native', 'box')
  assert.throws(() => evaluate({ ...scene, animation: undefined }), /requires animation/)
  scene.parts!.platform.parent = 'carrier'
  scene.parts!.platform.position = [5, 0, 0]
  scene.parts!.platform.rotation = [0, 0, 0]
  scene.parts!.carrier = { ...scene.parts!.marker, parent: null }
  for (const track of scene.animation!.tracks) track.target = track.target.replace('platform', 'carrier')
  const { frames } = await simulate(evaluate(scene), 80, 80)
  close(frames[1].transforms.platform.slice(12, 15), [10, 5, 0])
})

test('Rapier measures impact speed relative to an animated platform', async () => {
  const result = await simulate(fixture('rapier', 'box'), 30, 30, { impactLog: {} })
  const [hit] = result.impactLog!.events
  assert.deepEqual(hit.pair, ['ball', 'platform'])
  assert.ok(Math.abs(hit.closingMmS - 100) < 0.01, JSON.stringify(hit))
  assert.ok(Math.abs(hit.pointMm[0] + 6) < 0.01)
})
