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
    makeMovie({ ...scene, physics: sceneSchema.parse(physics).physics }, 1),
    /separately/,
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
