import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import track from '../examples/canal-sprint.json' with { type: 'json' }
import { solara } from '../examples/solara.js'
import { attachVehicleArt } from '../src/vehicle-art.js'

const wheels = ['left', 'right', 'back', 'front'].map((root) => ({ root, members: [root + 'Hub'] }))
const options = { chassis: 'kart', scale: 2, wheels, prefix: 'car_', hideChassis: true }
const tire = { shape: 'cylinder', material: 'paint', dimensions: [4, 4, 1], rotation: [90, 0, 0] }
const art = {
  ...track,
  game: undefined,
  physics: undefined,
  materials: { paint: track.materials.ink },
  parts: {
    shell: { ...tire, shape: 'box', position: [0, 0, 5] },
    ...Object.fromEntries(
      wheels.flatMap(({ root }, i) => [
        [root, { ...tire, position: [i, 2, 3] }],
        [root + 'Hub', { ...tire, parent: root, position: [0, 0, 0.25] }],
      ]),
    ),
  },
}

test('art determines scaled axle, radius, and root-relative hub poses', () => {
  const course = { ...track, game: { ...track.game, invisibleMeshes: ['roof'] } }
  const scene = attachVehicleArt(course, art, options)
  const kart = scene.physics!.bodies.kart
  assert.ok(kart.type === 'dynamic' && kart.vehicle)
  assert.equal(kart.vehicle.radius, 4)
  assert.deepEqual(kart.vehicle.wheels[1], {
    ...track.physics.bodies.kart.vehicle.wheels[1],
    mount: [2, 4, 0],
    visual: 'car_right',
  })
  const parts = scene.parts!
  assert.deepEqual(parts.car_right.position, [2, 4, -3])
  assert.deepEqual(parts.car_rightHub.position, [0, 0, 0.5])
  assert.equal(parts.car_rightHub.parent, 'car_right')
  assert.equal(parts.car_shell.material, 'car_paint')
  assert.ok(parts.roof)
  assert.partialDeepStrictEqual(scene.game, { invisibleMeshes: ['roof', 'kart'] })
  assert.deepEqual(course.game.invisibleMeshes, ['roof'])
})

test('sag compensation and fixed lift change only body art', () => {
  const course = structuredClone(track)
  course.physics.bodies.kart.mass = 2
  course.physics.gravity[2] = -1500
  const base = attachVehicleArt(course, art, options)
  base.parts!.car_shell.position[2] += 3.25
  for (const bodyLift of [3.25, { sagMargin: 0.25 }])
    assert.deepEqual(attachVehicleArt(course, art, { ...options, bodyLift }), base)
})

test('invalid groups, IDs and collisions fail without changing the course', () => {
  const before = structuredClone(track)
  for (const change of [
    { scale: 0 },
    { chassis: 'missing' },
    { prefix: 'bad.' },
    { wheels: wheels.slice(1) },
    { exclude: ['left'] },
    { exclude: ['missing'] },
    ...['right', 'left', 'rightHub', 'missing', 'constructor'].map((member) => ({
      wheels: [{ root: 'left', members: [member] }, ...wheels.slice(1)],
    })),
  ])
    assert.throws(() => attachVehicleArt(track, art, { ...options, ...change }))
  const collision = { ...art, parts: { ...art.parts, roof: art.parts.shell } }
  assert.throws(
    () => attachVehicleArt(track, collision, { ...options, prefix: '', replaceChildren: true }),
    /Duplicate part roof/,
  )
  assert.throws(
    () =>
      attachVehicleArt(
        { ...track, materials: { ...track.materials, car_paint: track.materials.ink } },
        art,
        options,
      ),
    /Duplicate material|Duplicate part/,
  )
  assert.deepEqual(track, before)
})

test('Solara keeps its original wheel layout and lifts the coupe shell by 1.14 mm', () => {
  const scene = solara()
  const parts = scene.parts!
  assert.equal(Object.keys(parts).length, 290)
  assert.ok(!parts.rearLCap && !parts.part179)
  assert.partialDeepStrictEqual(scene.game, { invisibleMeshes: ['kart'] })
  assert.equal(parts.part1.material, 'auto_copper')
  const scale = 6 / 13
  assert.equal(parts.part1.position[2], 5.1 * scale + (-2.55 - 3.32 * scale) + (1 + 0.14))
  const kart = scene.physics!.bodies.kart
  assert.ok(kart.type === 'dynamic' && kart.vehicle)
  const roots = ['part56', 'part31', 'part130', 'part105']
  assert.deepEqual(kart.vehicle, {
    ...track.physics.bodies.kart.vehicle,
    radius: 3.36 * scale,
    restLength: 2.55,
    wheels: track.physics.bodies.kart.vehicle.wheels.map((w, i) => ({
      ...w,
      visual: roots[i],
      mount: [(i < 2 ? -7.68 : 7.68) * scale, i % 2 ? 6 : -6, 0],
    })),
  })
  for (const root of roots) {
    assert.equal(parts[root].parent, 'kart')
    assert.ok(Math.abs(parts[root].position[2] + 2.55) < 1e-12)
    assert.equal(Object.values(parts).filter((p) => p.parent === root).length, 23)
  }
})
