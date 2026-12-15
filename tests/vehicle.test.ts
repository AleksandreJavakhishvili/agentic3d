import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openPhysics, openStudio } from '../src/sdk.js'
import { verifyOfflineWin } from './offline-win.js'
import { replay } from '../src/game/session.js'
import game from '../examples/canal-sprint.json' with { type: 'json' }
import demo from '../examples/replays/canal-sprint.json' with { type: 'json' }
import example from '../examples/physics.json' with { type: 'json' }
function car(backend = 'native', z = 7) {
  const wheels = [-5, 5].flatMap((x) =>
    [-6, 6].map((y) => ({ mount: [x, y, 0], steer: y > 0, driven: true })),
  )
  return {
    ...example,
    parts: {
      car: { shape: 'box', position: [0, 0, z], dimensions: [8, 16, 4], material: 'brass' },
      road: { shape: 'box', position: [0, 0, -1], dimensions: [3000, 3000, 2], material: 'slate' },
    },
    physics: {
      backend,
      dt: 1 / 120,
      gravity: [0, 0, -1000],
      bodies: {
        car: {
          type: 'dynamic',
          shape: 'box',
          mass: 1,
          vehicle: {
            wheels,
            radius: 3,
            restLength: 5,
            stiffness: 250,
            damping: 12,
            driveN: 0.2,
            brakeN: 0.45,
            grip: 1,
          },
        },
        road: { type: 'fixed', shape: 'box', friction: 1 },
      },
    },
  }
}

function near(actual: number, target: number, epsilon = 0.003) {
  assert.ok(Math.abs(actual - target) < epsilon, actual + ' expected ' + target)
}
for (const backend of ['native', 'rapier']) {
  test(backend + ' suspension settles and drive obeys force and grip limits', async (t) => {
    const world = await openPhysics(evaluate(car(backend, 12)))
    t.after(() => world.free())
    world.driveVehicle('car', { throttle: 1, steer: 1 })
    world.step()
    assert.equal(world.vehicleState()!.car.wheels[0].ground, null)
    near(world.motion('car').velocityMmS[1], 0)
    for (let i = 1; i < 120; i++) world.step()
    near(world.motion('car').centerMm[2], 7)
    for (const wheel of world.vehicleState()!.car.wheels) {
      near(wheel.normalN, 0.25)
      near(wheel.compressionMm, 1)
    }
    for (let i = 0; i < 120; i++) {
      world.driveVehicle('car', { throttle: 1, steer: 0 })
      world.step()
    }
    near(world.motion('car').velocityMmS[1], 200)
    for (const wheel of world.vehicleState()!.car.wheels) near(wheel.driveN, 0.05)
    for (let i = 0; i < 180; i++) {
      world.driveVehicle('car', { throttle: 1, steer: 0, brake: 1 })
      world.step()
    }
    near(world.motion('car').velocityMmS[1], 0)
    world.reset('car')
    assert.equal(world.vehicleState()!.car.wheels[0].rollRad, 0)
    assert.throws(() => world.driveVehicle('car', { throttle: 2, steer: 0 }))
    assert.throws(() => world.driveVehicle('road', { throttle: 1, steer: 0 }))
  })
  test(backend + ' loss of grip, disabled road and one tick controls', async (t) => {
    const scene = car(backend)
    scene.physics.bodies.road.friction = 0
    const world = await openPhysics(evaluate(scene))
    t.after(() => world.free())
    world.driveVehicle('car', { throttle: 1, steer: 0.5 })
    world.step()
    near(world.motion('car').velocityMmS[1], 0)
    near(world.vehicleState()!.car.wheels[1].steerDeg, 15)
    world.enable('road', false)
    world.step()
    assert.equal(world.vehicleState()!.car.throttle, 0)
    assert.ok(world.vehicleState()!.car.wheels.every((w) => w.ground === null))
  })
  test(
    backend + ' wheel forces conserve linear and angular momentum on a moving platform',
    async (t) => {
      const scene = car(backend)
      scene.physics.gravity = [0, 0, 0]
      scene.parts.road.dimensions = [36, 36, 2]
      Object.assign(scene.physics.bodies.road, { type: 'dynamic', mass: 4 })
      const world = await openPhysics(evaluate(scene))
      t.after(() => world.free())
      world.driveVehicle('car', { throttle: 1, steer: 0.4 })
      world.step()
      const v = world.motion('car').velocityMmS
      assert.ok(v[1] > 0 && v[2] > 0)
      world.motion('road').velocityMmS.forEach((speed, i) => near(v[i] + 4 * speed, 0))
      // Both centers start on the Z axis at rest. Compare orbital plus spin
      // momentum about the origin using the initial box inertia tensors.
      function angular(name: 'car' | 'road', mass: number) {
        const [x, y, z] = scene.parts[name].dimensions
        const height = scene.parts[name].position[2]
        const {
          velocityMmS: [vx, vy],
          spinRadS: [wx, wy, wz],
        } = world.motion(name)
        return [
          ((y * y + z * z) * wx) / 12 - height * vy,
          ((x * x + z * z) * wy) / 12 + height * vx,
          ((x * x + y * y) * wz) / 12,
        ].map((value) => mass * value)
      }
      const chassis = angular('car', 1)
      angular('road', 4).forEach((value, i) => near(value + chassis[i], 0))
    },
  )
  test(backend + ' Canal Sprint steering, gate order and trace telemetry', async (t) => {
    const frame = evaluate({ ...game, physics: { ...game.physics, backend } })
    const win = await replay(frame, demo.inputs)
    assert.equal(win.status, 'won')
    assert.equal(win.ticks, 263)
    assert.equal(win.score, 2)
    const loss = await replay(frame, [
      { x: 0, y: 1, ticks: 300 },
      { x: 0, y: 0, ticks: 600 },
      { x: 0, y: 0, ticks: 600 },
    ])
    assert.equal(loss.status, 'lost')
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      scene: frame.scene,
      label: 'Canal Sprint',
    })
    const trace = await studio.call('trace_game', { revision, ...demo, observe: ['kart'], stride: 10 })
    assert.ok(
      trace.samples.some((s) =>
        s.vehicles!.kart.wheels.some((w) => w.steerDeg > 0 && w.ground === 'west'),
      ),
    )
    assert.deepEqual(trace.samples.at(-1)?.vehicles, win.vehicles)
  })
}
test('wheel attachments follow compression and reject conflicting ownership', async (t) => {
  const frame = evaluate(game)
  const world = await openPhysics(frame)
  t.after(() => world.free())
  world.step()
  near(world.transforms().frontL[14], 3)
  await assert.rejects(openPhysics(frame, { energy: true }), /wheel/)
  const bad = structuredClone(game)
  bad.physics.bodies.kart.vehicle.wheels[0].visual = 'roof'
  assert.throws(() => evaluate(bad), /Wheel visual/)
})
test('Canal Sprint runs offline', { skip: !process.env.TEST_CHROME }, async (t) => {
  await verifyOfflineWin(t, evaluate(game), demo)
})

test('an airborne chassis shares the wheel batch with a single grounded wheel', async (t) => {
  const scene = car()
  scene.physics.bodies.car.vehicle.wheels = [{ mount: [0, 0, 0], steer: false, driven: true }]
  const frame = evaluate({
    ...scene,
    parts: { ...scene.parts, air: { ...scene.parts.car, position: [50, 0, 100] } },
    physics: { ...scene.physics, bodies: { ...scene.physics.bodies, air: scene.physics.bodies.car } },
  })
  const world = await openPhysics(frame)
  t.after(() => world.free())
  world.step()
  const state = world.vehicleState()
  assert.ok(state)
  assert.equal(state.air.wheels[0].ground, null)
  assert.equal(state.car.wheels[0].ground, 'road')
  assert.ok(state.car.wheels[0].normalN > 0)
})

test('Solara coupe drives through both gates with rotating wheel assemblies', async () => {
  const { solara } = await import('../examples/solara.js')
  const frame = evaluate(solara())
  const result = await replay(frame, demo.inputs)
  assert.equal(result.won, true)
  assert.equal(result.score, 2)
  assert.ok(result.hidden.includes('kart'))
  assert.ok(!result.hidden.includes('part1'))
  for (const wheel of result.vehicles!.kart.wheels) {
    assert.equal(wheel.ground, 'east')
    assert.ok(Math.abs(wheel.rollRad) > 20)
  }
  // The rim is a child of a rolling tire. Both must finish on the far bank.
  for (const id of [
    'part31',
    'part32',
    'part56',
    'part57',
    'part105',
    'part106',
    'part130',
    'part131',
  ]) {
    assert.ok(result.transforms[id][12] > 30, id)
  }
})

test(
  'offline Solara supports replay and keyboard driving',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const { solara } = await import('../examples/solara.js')
    await verifyOfflineWin(t, evaluate(solara()), demo, async (page) => {
      await page.getByRole('button', { name: 'Play again' }).click()
      await page.waitForFunction(() => document.body.dataset.status === 'playing')
      await page.keyboard.down('w')
      await page.waitForFunction(() => document.querySelector('#score')?.textContent === '1', null, {
        timeout: 12000,
      })
      await page.keyboard.up('w')
      await page.keyboard.down('Space')
      await page.keyboard.up('Space')
      assert.equal(await page.locator('#action').textContent(), 'Brake')
    })
  },
)
