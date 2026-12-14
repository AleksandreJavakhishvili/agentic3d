import { home } from './isolated.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { z } from 'zod'
import animation from '../examples/animation.json' with { type: 'json' }
import physics from '../examples/physics.json' with { type: 'json' }
import { sceneSchema } from '../src/schema.js'

import { makeMovie, movieShape } from '../src/movie.js'
const tiny = { width: 64, height: 64, samples: 1, backend: 'cpu' } as const
const folder = join(home, 'exports')

test('reject invalid options, ambiguous motion and excessive work before encoding', async () => {
  const schema = z.strictObject(movieShape)
  for (const options of [{ revision: 1 }, { width: 65 }, { fps: 0 }, { duration: -1 }, { samples: 0 }])
    assert.equal(schema.safeParse(options).success, false)
  const scene = sceneSchema.parse(animation)
  await assert.rejects(makeMovie(scene, 1, { ...tiny, fps: 60, duration: 11 }), /600 frames/)
  await assert.rejects(makeMovie(scene, 1, { width: 4096, height: 4096 }), /budget/)
  await assert.rejects(makeMovie({ ...scene, animation: undefined }, 1), /requires/)
  await assert.rejects(
    makeMovie(
      sceneSchema.parse({
        ...physics,
        animation: {
          duration: 1,
          tracks: [{ target: 'parts.marble.position', keys: [{ time: 0, value: [0, 0, 0] }] }],
        },
      }),
      1,
    ),
    /conflicts with physics/,
  )
  assert.deepEqual(await readdir(home), [])
})

test('encode distinct H.264 clips with authored timing and fixed-step physics', async () => {
  const paths = []
  for (const [scene, fps, frames] of [
    [sceneSchema.parse(animation), 1, 4],
    [sceneSchema.parse(physics), 7, 7],
  ] as const) {
    const original = structuredClone(scene)
    const movie = await makeMovie(scene, 9, { ...tiny, fps })
    assert.deepEqual(scene, original)
    assert.equal(movie.fps, fps)
    assert.equal(movie.frames, frames)
    assert.equal(dirname(movie.path), folder)
    paths.push(basename(movie.path))
    const decoded = execFileSync('ffmpeg', [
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
    assert.equal(decoded.length, frames * size)
    assert.notDeepEqual(decoded.subarray(0, size), decoded.subarray(size, 2 * size))
    const data = execFileSync('ffprobe', [
      '-v',
      'error',
      '-count_frames',
      '-show_entries',
      'stream=codec_name,width,height,avg_frame_rate,nb_read_frames,pix_fmt',
      '-of',
      'json',
      movie.path,
    ])
    assert.deepEqual(JSON.parse(data.toString()).streams, [
      {
        codec_name: 'h264',
        width: 64,
        height: 64,
        avg_frame_rate: fps + '/1',
        nb_read_frames: String(frames),
        pix_fmt: 'yuv420p',
      },
    ])
  }
  assert.deepEqual(await readdir(home), ['exports'])
  assert.deepEqual((await readdir(folder)).sort(), paths.sort())
})

test('a decimal end time on a frame boundary excludes the endpoint', async () => {
  const movie = await makeMovie(sceneSchema.parse(physics), 9, { ...tiny, fps: 50, duration: 0.14 })
  assert.equal(movie.frames, 7)
})

test('a bad camera sample after frame zero leaves no partial movie', async () => {
  const before = await readdir(folder).catch(() => [])
  const scene = sceneSchema.parse(animation)
  scene.animation!.tracks = [
    {
      target: 'camera.eye',
      keys: [
        { time: 0, value: scene.camera.eye },
        { time: 1, value: scene.camera.target },
      ],
    },
  ]
  await assert.rejects(makeMovie(scene, 9, { ...tiny, fps: 1 }), /coincide/)
  assert.deepEqual(await readdir(folder), before)
})

test('combined tracks and rigid bodies stream poses with attached geometry', async () => {
  const { motionFrames, freezeMotion, evaluate } = await import('../src/sdk.js')
  const scene = sceneSchema.parse({
    ...physics,
    parts: {
      ...physics.parts,
      marker: {
        parent: 'marble',
        shape: 'box',
        dimensions: [1, 1, 1],
        material: 'rim',
        position: [0, 0, 6],
      },
    },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'camera.span',
          keys: [
            { time: 0, value: 145 },
            { time: 1, value: 95 },
          ],
        },
        {
          target: 'parts.marker.position',
          keys: [
            { time: 0, value: [0, 0, 6] },
            { time: 1, value: [0, 0, 8] },
          ],
        },
      ],
    },
  })
  const initial = structuredClone(scene)
  for (const backend of ['native', 'rapier'] as const) {
    scene.physics!.backend = backend
    const frames = []
    for await (const frame of motionFrames(scene, [0, 0.05, 0.1])) frames.push(frame)
    const [start, mid, last] = frames
    const fixed = await freezeMotion(scene, 0.1)
    assert.equal(fixed.physics, undefined)
    assert.equal(fixed.animation, undefined)
    assert.equal(fixed.camera.span, last.scene.camera.span)
    const restored = evaluate(fixed)
    for (const [name, obj] of Object.entries(last.model.objects)) {
      assert.ok(
        obj.matrix.every((v, i) => Math.abs(v - restored.model.objects[name].matrix[i]) < 1e-4),
        name,
      )
    }
    assert.equal(start.model.objects.marker.matrix[14], 56)
    assert.equal(mid.scene.camera.span, 142.5)
    assert.ok(last.model.objects.marble.matrix[14] < 50)
    // After the bounce the marker rotates with the ball. Its radius stays keyed.
    const offset = [12, 13, 14].map(
      (i) => last.model.objects.marker.matrix[i] - last.model.objects.marble.matrix[i],
    )
    assert.ok(Math.abs(Math.hypot(...offset) - 6.2) < 1e-4)
    assert.equal(start.model.objects.marble.matrix[14], 50)
  }
  assert.deepEqual(scene, initial)
  const movie = await makeMovie(scene, 1, { ...tiny, duration: 0.25, fps: 12 })
  assert.equal(movie.frames, 3)
})

test(
  'a frozen still matches the editable sample and leaves history alone',
  { skip: !process.env.TEST_RENDER },
  async (t) => {
    const { openStudio } = await import('../src/sdk.js')
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: 1,
      label: 'Motion',
      scene: sceneSchema.parse(physics),
    })
    const args = { revision, time: 0.2, freeze: true }
    const expected = await studio.call('sample', args)
    assert.notDeepEqual(expected.parts!.marble.position, physics.parts.marble.position)
    await studio.call('render', { ...args, ...tiny })
    const [shot] = await studio.call('renders', { revision, includeScene: true })
    assert.deepEqual(shot.scene, expected)
    assert.equal((await studio.call('inspect', {})).revision, revision)
  },
)
