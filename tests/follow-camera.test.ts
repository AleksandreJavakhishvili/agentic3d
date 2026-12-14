import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Vector3 } from 'three'
import { openStudio, sceneSchema } from '../src/sdk.js'
import { evaluate } from '../src/scene.js'
import { createFollower, followSchema } from '../src/game/follow.js'
import { createSession, replay } from '../src/game/session.js'
import { traceGame } from '../src/game/trace.js'
import { freezeGame, gameFrames } from '../src/game/capture.js'
import level from '../examples/lantern-run.json' with { type: 'json' }
import recording from '../examples/replays/lantern-run.json' with { type: 'json' }

const scene = sceneSchema.parse(level)
test('follow resolves the dead zone, half-life and bounds before overlaying shot tracks', () => {
  const shot = sceneSchema.parse({
    ...level,
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'camera.eye',
          keys: [
            { time: 0, value: level.camera.eye },
            { time: 1, value: [3, -72, 120] },
          ],
        },
        {
          target: 'camera.target',
          keys: [
            { time: 0, value: level.camera.target },
            { time: 1, value: [3, 0, 0] },
          ],
        },
      ],
    },
  })
  const f = createFollower(shot, followSchema.parse({ ...level.game.follow, halfLife: 0.01 }), 0.01)
  f.advance(new Vector3(0, 6, 5), true)
  assert.deepEqual(f.camera(0).target, [12, 0, 0])
  f.advance(new Vector3(3, 7, 7), false)
  assert.equal(f.camera(0).target[0], 12)
  f.advance(new Vector3(10, 7, 7), false)
  assert.equal(f.camera(0).target[0], 15)
  f.advance(new Vector3(500, 7, 7), false)
  assert.equal(f.camera(0).target[0], 81.5)
  assert.deepEqual(f.camera(1).eye, [84.5, -72, 120])
  assert.deepEqual(f.camera(1).target, [84.5, 0, 0])
  assert.throws(() => followSchema.parse({ deadZone: [-1, 0, 0] }))
  assert.throws(() => followSchema.parse({ bounds: { min: [1, 0, 0], max: [0, 0, 0] } }))
})
test('tracking validates references and snaps after reset even with damping', async (t) => {
  const make = (entity: string) =>
    evaluate(
      sceneSchema.parse({
        ...level,
        game: {
          ...level.game,
          follow: { entity, halfLife: 0.5 },
          rules: [{ on: { type: 'action' }, actions: [{ type: 'reset', target: 'pearl' }] }],
        },
      }),
    )
  await assert.rejects(async () => createSession(make('missing')), /Unknown entity/)
  const session = await createSession(make('pearl'))
  t.after(() => session.free())
  const start = session.snapshot().camera!
  assert.deepEqual(start.target, [-180, 0, 0])
  start.target[0] = 10
  for (let i = 0; i < 100; i++) session.step({ x: 1, y: 0 })
  assert.ok(session.snapshot().camera!.target[0] > -180)
  session.step({ x: 0, y: 0, action: true })
  assert.deepEqual(session.snapshot().camera!.target, [-180, 0, 0])
})
for (const backend of ['native', 'rapier']) {
  test(backend + ' follows the winning run independently of sample cadence and gameplay', async () => {
    const physics = { ...level.physics, backend }
    const source = sceneSchema.parse({ ...level, physics })
    const frame = evaluate(source)
    const { camera, ...result } = await replay(frame, recording.inputs)
    assert.equal(result.won, true)
    assert.ok(camera!.target[0] > 110)
    const fixed = sceneSchema.parse({ ...level, physics, game: { ...level.game, follow: undefined } })
    assert.deepEqual(await replay(evaluate(fixed), recording.inputs), result)
    const { samples } = await traceGame(frame, { ...recording, stride: 137, offset: 0, limit: 256 })
    const shots = []
    for await (const f of gameFrames(source, recording, [...samples.map((x) => x.tick), 660]))
      shots.push(f.scene.camera)
    assert.deepEqual(shots, [...samples.map((x) => x.camera), camera])
    assert.deepEqual((await freezeGame(source, { ...recording, tick: 137 })).camera, samples[1].camera)
  })
}
test(
  'visibility checks and single observations use the replay camera',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', { scene, label: 'Lantern Run', base: 1 })
    const options = { revision, replay: recording, width: 360, height: 240, watch: ['pearl'] }
    const tracked = await studio.call('audit_game', { ...options, stride: 25 })
    assert.equal(tracked.audit!.passed, true)
    const still = await studio.call('observe_game', options)
    assert.deepEqual(still.camera, tracked.camera)
    assert.equal(still.segmentationSha256, tracked.segmentationSha256)
    const fixed = await studio.call('audit_game', {
      ...options,
      stride: 100,
      changes: {
        game: sceneSchema.parse({ ...level, game: { ...level.game, follow: undefined } }).game,
      },
    })
    assert.equal(fixed.audit!.firstFailure?.tick, 0)
  },
)
