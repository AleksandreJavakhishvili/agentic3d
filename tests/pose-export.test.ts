import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { NodeIO } from '@gltf-transform/core'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import { openStudio, patchSchema, sceneSchema, simulationFrames } from '../src/sdk.js'
import drop from '../examples/physics.json' with { type: 'json' }
import tide from '../examples/tide-dial.json' with { type: 'json' }
import tilt from '../examples/patches/tide-dial-tilt.json' with { type: 'json' }
import ride from '../examples/replays/tide-dial.json' with { type: 'json' }

test('one temporary replay pose produces matching scene, GLB, CAD and movie exports', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: sceneSchema.parse(tide),
    label: 'dial',
  })
  const changes = patchSchema.parse({
    ...tilt,
    materials: { testBody: tide.materials.porcelain },
    parts: { rider: { material: 'testBody' } },
  })
  const trace = await studio.call('trace_game', { revision, changes, ...ride, capture: true })
  assert.ok(trace.capture)
  const pose = { ...trace.capture, replay: { ...trace.capture.replay, tick: 90 } }
  const sampled = await studio.call('sample', pose)
  const z = sampled.parts!.rider.position[2]
  assert.ok(Math.abs(z - 6.8229823) < 1e-4)
  const saved = await studio.call('export', { ...pose, shot: false })
  assert.deepEqual(JSON.parse(await readFile(saved.project, 'utf8')), sampled)
  const nodes = (await new NodeIO().read(saved.asset)).getRoot().listNodes()
  const rider = nodes.find((n) => n.getName() === 'rider')
  assert.ok(rider)
  assert.ok(Math.abs(rider.getTranslation()[2] - z) < 1e-5)
  const cad = await studio.call('cad', { ...pose, format: 'stl', material: 'testBody' })
  assert.equal(cad.objects, 1)
  const mesh = new STLLoader().parse(Uint8Array.from(await readFile(cad.path)).buffer)
  mesh.computeBoundingBox()
  assert.ok(Math.abs(mesh.boundingBox!.min.z - (z - 3)) < 1e-5)
  assert.ok(Math.abs(mesh.boundingBox!.max.z - (z + 3)) < 1e-5)
  const tiny = { width: 96, height: 64, backend: 'cpu', samples: 1, fps: 2 } as const
  const movie = await studio.call('movie', { ...pose, ...tiny })
  assert.equal(movie.frames, 4)
  const reference = await studio.call('movie', {
    revision,
    changes,
    replay: { inputs: ride.inputs.slice(0, 1) },
    ...tiny,
  })
  const data = pixels(movie.path)
  assert.equal(data.length, 4 * 96 * 64 * 3)
  assert.deepEqual(data, pixels(reference.path))
  const original = await studio.call('movie', { revision, replay: pose.replay, ...tiny })
  assert.notDeepEqual(data, pixels(original.path))
  await assert.rejects(
    studio.call('movie', { ...pose, ...tiny, replay: { ...ride, tick: 137 } }),
    /exceeds recording/,
  )
  const animated = await studio.call('export', { ...pose, motion: { fps: 12 }, shot: false })
  const manifest = JSON.parse(await readFile(animated.manifest, 'utf8'))
  assert.deepEqual(manifest.replay, pose.replay)
  assert.equal(manifest.motion.duration, 1.5)
  assert.deepEqual(JSON.parse(await readFile(animated.project, 'utf8')).animation, changes.animation)
  const end = await lastTranslation(animated.asset, 'rider')
  assert.ok(Math.abs(end[2] - z) < 1e-5)
  await assert.rejects(studio.call('export', { revision, time: 0, motion: {} }), /single pose/)
  await assert.rejects(studio.call('export', { ...pose, renderId: 'example' }), /saved render/)
  const live = await studio.call('export', { revision, changes })
  assert.deepEqual(JSON.parse(await readFile(live.project, 'utf8')).animation, changes.animation)
  assert.equal((await studio.call('inspect', {})).revision, revision)
})

async function lastTranslation(path: string, name: string) {
  const root = (await new NodeIO().read(path)).getRoot()
  const channel = root
    .listAnimations()[0]
    .listChannels()
    .find((c) => c.getTargetNode()?.getName() === name && c.getTargetPath() === 'translation')
  assert.ok(channel)
  const output = channel.getSampler()!.getOutput()!
  return output.getElement(output.getCount() - 1, [])
}

function pixels(path: string) {
  return execFileSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    path,
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1',
  ])
}

test('a temporary drop ends at the native impact pose and holds it past the final tick', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = sceneSchema.parse(drop)
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene,
    label: 'drop',
  })
  const changes = { parts: { marble: { position: [-40, 0, 35] as [number, number, number] } } }
  const run = await studio.call('simulate', {
    revision,
    changes,
    backend: 'native',
    steps: 60,
    capture: 'impact',
    stop: { kind: 'contact', phase: 'begin', pair: ['marble', 'tray'] },
  })
  assert.ok(run.capture)
  const { simulation } = run.capture
  assert.equal(simulation.tick, 10)
  const expected = await studio.call('sample', run.capture)
  assert.ok(Math.abs(expected.parts!.marble.position[2] - 6) < 1e-6)
  const live = await studio.call('export', { revision, changes })
  const source = sceneSchema.parse(JSON.parse(await readFile(live.project, 'utf8')))
  const heights = []
  for await (const frame of simulationFrames(source, simulation, [0, 5, 10, 10]))
    heights.push(frame.model.objects.marble.matrix[14])
  assert.equal(heights[0], 35)
  assert.ok(heights[1] > 6 && heights[1] < 35)
  assert.equal(heights[2], expected.parts!.marble.position[2])
  assert.equal(heights[3], heights[2])
  for (const tick of [11, 2.5, -1]) {
    await assert.rejects(
      simulationFrames(source, simulation, [tick]).next(),
      /simulation ticks|motion times/,
    )
  }
  const animated = await studio.call('export', { ...run.capture, motion: { fps: 60 }, shot: false })
  assert.deepEqual(JSON.parse(await readFile(animated.manifest, 'utf8')).simulation, simulation)
  const end = await lastTranslation(animated.asset, 'marble')
  assert.ok(Math.abs(end[2] - 6) < 1e-5)
  const exported = await studio.call('export', run.capture)
  assert.deepEqual(JSON.parse(await readFile(exported.project, 'utf8')), expected)
  const tiny = { width: 160, height: 96, samples: 2, backend: 'cpu', fps: 60 } as const
  const movie = await studio.call('movie', { ...run.capture, ...tiny })
  assert.equal(movie.frames, 6)
  const rebound = await studio.call('movie', {
    ...run.capture,
    ...tiny,
    simulation: { ...simulation, impactPair: undefined },
  })
  assert.notDeepEqual(pixels(movie.path), pixels(rebound.path))
  await assert.rejects(
    studio.call('movie', { ...run.capture, ...tiny, replay: ride }),
    /simulation or replay/,
  )
  assert.equal((await studio.call('inspect', {})).revision, revision)
})
