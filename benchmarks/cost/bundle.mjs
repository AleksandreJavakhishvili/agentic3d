// Measure delivery from an existing revision or an edit, keeping the actual MCP image payload.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { binary } from '../native-cli.mjs'
import { loadGlb } from '../../tools/load-verified-glb.mjs'
import { cwd, normalize, recordCalls, withMcp } from './client.mjs'

const readJson = (path) => JSON.parse(readFileSync(path))
const example = (name) => readJson(join(cwd, 'examples', name + '.json'))
const color = '#c5e5ff'
const settings = { width: 128, height: 96, samples: 4, denoise: 'guided', sampler: 'progressive' }
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

function checkRender(messages, shot, inline) {
  const { content } = JSON.parse(messages.at(-1))
  assert.equal(content.length, inline ? 2 : 1)
  assert.equal(content[0].type, 'text')
  if (inline) {
    assert.equal(content[1].type, 'image')
    assert.equal(content[1].mimeType, 'image/png')
    assert.equal(content[1].data, readFileSync(shot.png, 'base64'))
  }
}

async function verifyFiles(shot, original, pose) {
  const { revision, manifest, renderId } = shot
  assert.deepEqual(shot, { revision, manifest, renderId })
  assert.ok(renderId)
  assert.equal(basename(manifest), 'delivery.json')
  const delivery = readJson(manifest)
  const { request, sha256 } = delivery
  assert.equal(delivery.version, 1)
  assert.equal(delivery.revision, revision)
  assert.equal(delivery.instances, original.exported.instances)
  assert.equal(delivery.meshes, original.exported.meshes)
  const expected = { ...settings }
  for (const key of ['label', 'sampleSeed', 'backend', 'toneMapping', 'adaptive']) {
    expected[key] = original.shot[key]
  }
  if (pose.replay) expected.replay = pose.replay
  if (pose.time !== undefined) expected.time = pose.time
  assert.deepEqual(request, expected)

  const file = (name) => join(dirname(manifest), name)
  const model = file('model.glb')
  const png = file('render.png')
  const scene = file('scene.json')
  assert.deepEqual(sha256, {
    'model.glb': digest(model),
    'render.png': digest(png),
    'scene.json': digest(scene),
  })
  assert.equal(sha256['model.glb'], digest(original.exported.asset))
  assert.equal(sha256['render.png'], digest(original.shot.png))
  await loadGlb(model)
  return { scene: readJson(scene), request, sha256 }
}

async function verifyBundle(call, shot, original, pose) {
  const { revision } = shot
  const { scene, request, sha256 } = await verifyFiles(shot, original, pose)

  const reopened = await call('replace', {
    base: revision,
    label: 'Reopen',
    scene,
    select: [],
  })
  assert.notEqual(reopened.revision, revision)
  const restored = await call('render', { ...request, revision: reopened.revision })
  const frame = { revision: reopened.revision }
  for (const key of ['time', 'replay']) {
    if (key in request) frame[key] = request[key]
  }
  const exported = await call('export_glb', frame)
  assert.equal(digest(restored.png), sha256['render.png'])
  assert.equal(digest(exported.asset), sha256['model.glb'])
}

async function measureEdits(client, name, material, changes, pose) {
  const { call } = recordCalls(client)
  const scene = example(name)
  const saved = await call('replace', { base: 1, label: scene.name, scene })
  const expected = structuredClone(saved.scene)
  assert.notEqual(expected.materials[material].color, color)
  expected.materials[material].color = color
  const deliver = { ...settings, ...pose }
  let base = saved.revision
  let reference
  for (const mode of ['EditThenBundle', 'EditDeliver']) {
    const measured = recordCalls(client)
    const edit = { base, label: 'Recolor', changes }
    let shot
    if (mode === 'EditThenBundle') {
      const { revision } = await measured.call('edit', { ...edit, select: [] })
      assert.equal(revision, base + 1)
      shot = await measured.call('render', { revision, ...deliver, bundle: true })
      reference = {
        shot: await call('render', { revision, ...deliver, inline: false }),
        exported: await call('export_glb', { revision, ...pose }),
      }
    } else {
      shot = await measured.call('edit', { ...edit, deliver })
      assert.deepEqual(shot.besideManifest, ['model.glb', 'render.png', 'scene.json'])
      delete shot.besideManifest // already counted in measured.messages
    }
    assert.equal(shot.revision, base + 1)
    checkRender(measured.messages, shot, false)
    const bundle = await verifyFiles(shot, reference, pose)
    assert.deepEqual(bundle.scene, expected)
    assert.deepEqual((await call('inspect', { revision: shot.revision })).scene, expected)
    report[name + mode] = normalize(measured.messages)

    const restored = await call('restore', {
      base: shot.revision,
      revision: saved.revision,
      label: 'Undo',
    })
    assert.equal(restored.revision, shot.revision + 1)
    assert.deepEqual(restored.scene, saved.scene)
    base = restored.revision
  }
}

const report = {}
for (const [name, material, pose] of [
  ['allegra', 'stone', {}],
  ['animation', 'copper', { time: 1.25 }],
  ['porter', 'cargo', { replay: example('replays/porter') }],
]) {
  const changes = { materials: { [material]: { color } } }
  await withMcp([], (client) => measureEdits(client, name, material, changes, pose), binary)
  const preview = name === 'allegra' ? { changes } : pose
  await withMcp(
    [],
    async (client) => {
      const { call } = recordCalls(client)
      const scene = example(name)
      const { revision } = await call('replace', { base: 1, label: scene.name, scene, select: [] })
      const frame = { revision, ...preview }
      const render = { ...frame, ...settings }
      let original
      for (const [mode, options] of [
        ['Separate', {}],
        ['NoInline', { inline: false }],
        ['Bundle', { bundle: true }],
      ]) {
        const measured = recordCalls(client)
        const shot = await measured.call('render', { ...render, ...options })
        assert.equal(shot.revision, revision)
        checkRender(measured.messages, shot, mode === 'Separate')
        if (options.bundle) {
          await verifyBundle(call, shot, original, pose)
        } else {
          const exported = await measured.call('export_glb', frame)
          assert.equal(exported.revision, revision)
          if (pose.replay) assert.equal(shot.replay.status, 'won')
          if (original) {
            assert.equal(digest(shot.png), digest(original.shot.png))
            assert.equal(digest(exported.asset), digest(original.exported.asset))
          } else {
            original = { shot, exported }
          }
        }
        report[name + mode] = normalize(measured.messages)
      }
      const separate = report[name + 'Separate']
      const noInline = report[name + 'NoInline']
      assert.equal(JSON.parse(separate[1]).content[0].text, JSON.parse(noInline[1]).content[0].text)
      assert.deepEqual(separate.slice(2), noInline.slice(2))
    },
    binary,
  )
}
console.log(JSON.stringify(report))
