import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { Matrix4, Vector3 } from 'three'
import {
  evaluate,
  openStudio,
  freezeGame,
  gameFrames,
  sceneSchema,
  freezeMotion,
  motionFrames,
  type Frame,
} from '../src/sdk.js'
import { makeMovie } from '../src/movie.js'
import orchard from '../examples/orchard.json' with { type: 'json' }
import crossing from '../examples/crossing.json' with { type: 'json' }
import replay from '../examples/replays/orchard.json' with { type: 'json' }
import ring from '../examples/allegra.json' with { type: 'json' }
import { playGame } from '../src/game.js'

const tiny = { backend: 'cpu', samples: 1, width: 96, height: 64 } as const
function matches(a: Frame, b: Frame) {
  assert.deepEqual(Object.keys(a.model.objects).sort(), Object.keys(b.model.objects).sort())
  for (const [name, part] of Object.entries(a.model.objects)) {
    const actual = b.model.objects[name]
    assert.equal(part.material, actual.material)
    const positions = (frame: Frame, key: string) => frame.model.meshes[key].positions
    const left = positions(a, part.mesh),
      right = positions(b, actual.mesh)
    assert.equal(left.length, right.length)
    const m1 = new Matrix4().fromArray(part.matrix),
      m2 = new Matrix4().fromArray(actual.matrix)
    const p = new Vector3(),
      q = new Vector3()
    for (let i = 0; i < left.length; i += 3) {
      p.fromArray(left, i).applyMatrix4(m1)
      q.fromArray(right, i).applyMatrix4(m2)
      assert.ok(p.distanceTo(q) < 1e-7, name)
    }
  }
}

test('frozen generated motion preserves world vertices and shares meshes', async () => {
  const scene = sceneSchema.parse({
    ...ring,
    physics: { backend: 'native', bodies: { shank: { type: 'dynamic', shape: 'sphere' } } },
  })
  const still = await freezeMotion(scene, 0.1)
  assert.equal(Object.keys(still.assets!).length, 3)
  assert.ok(still.parts!.shank.position[2] < -40)
  for await (const frame of motionFrames(scene, [0.1])) matches(frame, evaluate(still))
})

for (const backend of ['native', 'rapier']) {
  test(backend + ' replay keeps rule visibility and ends at the winning pose', async () => {
    const scene = sceneSchema.parse({
      ...orchard,
      fibers: {
        fringe: { source: 'door', count: 12, length: 0.2, radius: 0.04 },
        coat: { source: 'moon', count: 8, length: 0.1, radius: 0.01 },
      },
      physics: { ...orchard.physics, backend },
    })
    const orig = structuredClone(scene)
    const frames = []
    for await (const f of gameFrames(scene, replay, [0, 190, 190, 650])) frames.push(f)
    assert.ok(frames[0].model.objects.fringe)
    assert.equal(frames[1].model.objects.fringe, undefined)
    assert.ok(frames[0].model.objects.door)
    assert.equal(frames[1].model.objects.door, undefined)
    assert.equal(frames[1].model.objects.sun0_core, undefined)
    assert.deepEqual(frames[1], frames[2])
    assert.notEqual(frames[1].model.objects.moon.matrix, frames[2].model.objects.moon.matrix)
    assert.partialDeepStrictEqual(await playGame(evaluate(scene), replay.inputs), {
      won: true,
      transforms: { moon: frames[3].model.objects.moon.matrix },
    })
    const final = await freezeGame(scene, replay)
    assert.deepEqual(Object.keys(final.fibers!), ['coat'])
    for (const key of ['game', 'physics', 'animation', 'prefabs', 'instances'])
      assert.ok(!(key in final))
    matches(frames[3], evaluate(final))
    assert.deepEqual(scene, orig)
    await assert.rejects(freezeGame(scene, { ...replay, tick: 651 }), /ordered replay ticks/)
  })

  test(backend + ' replay captures moving gates with their visual children', async () => {
    const scene = sceneSchema.parse({ ...crossing, physics: { ...crossing.physics, backend } })
    const inputs = [{ x: 0, y: 0, ticks: 54 }]
    const frozen = evaluate(await freezeGame(scene, { inputs }))
    assert.notDeepEqual(
      frozen.model.objects.gate0bar0.matrix,
      evaluate(scene).model.objects.gate0bar0.matrix,
    )
    for await (const f of gameFrames(scene, { inputs }, [54])) matches(f, frozen)
  })
}

test('studio captures an exact tick without changing the source revision', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('inspect', {})
  const { revision } = await studio.call('replace', {
    base,
    label: 'orchard',
    scene: sceneSchema.parse(orchard),
  })
  const args = { revision, replay: { ...replay, tick: 143 } }
  const before = await studio.call('sample', { revision, replay: { ...replay, tick: 142 } })
  assert.ok(before.parts!.door)
  const after = await studio.call('sample', args)
  assert.equal(after.parts!.door, undefined)
  await assert.rejects(studio.call('sample', { ...args, time: 1 }), /Omit time/)
  await assert.rejects(studio.call('render', { ...args, freeze: true }), /Omit time/)
  if (process.env.TEST_RENDER) {
    await studio.call('render', { ...args, ...tiny })
    const [shot] = await studio.call('renders', { revision, includeScene: true })
    assert.deepEqual(shot.scene, after)
  }
  assert.equal((await studio.call('inspect', {})).revision, revision)
})

test('default replay movie includes final tick and ignores looping animation duration', async () => {
  const scene = sceneSchema.parse(crossing)
  const movie = await makeMovie(scene, 1, {
    ...tiny,
    fps: 10,
    replay: { inputs: [{ x: 1, y: 0, ticks: 24 }] },
  })
  assert.equal(movie.frames, 3)
  const bytes = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    movie.path,
    '-f',
    'rawvideo',
    '-pix_fmt',
    'gray',
    'pipe:1',
  ])
  const size = tiny.width * tiny.height
  assert.equal(bytes.length, 3 * size)
  assert.notDeepEqual(bytes.subarray(0, size), bytes.subarray(-size))
})
