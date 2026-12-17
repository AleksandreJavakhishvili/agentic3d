// Run from studio with node --import tsx. Arguments are home/log pairs.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync, cpSync, rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { AnimationMixer, LoopOnce } from 'three'
import { fixture } from './setup.mjs'
import { run } from '../native-cli.mjs'
import { loadGlb } from '../../tools/load-verified-glb.mjs'
import { verifyPose } from '../../tools/verify-pose.mjs'
import { usage } from '../../tools/agent-cost.mjs'

const retake = process.argv[2] === '--retake'
const finalRevision = retake ? 5 : 4
const settings = retake ? await import('../retake/setup.mjs') : null
const hash = (b) => createHash('sha256').update(b).digest('hex')
const digest = (f) => hash(readFileSync(f))
function playback(model, revision) {
  const [clip] = model.animations
  assert.equal(model.animations.length, 1)
  assert.equal(clip.duration, 1)
  const player = new AnimationMixer(model.scene)
  const action = player.clipAction(clip).setLoop(LoopOnce, 1)
  action.clampWhenFinished = true
  action.play()
  let worst = 0
  const expected = fixture()
  for (let n = 0; n <= 60; n++) {
    const t = n / 60,
      h = 1 - Math.abs(2 * t - 1)
    expected.parts.pip.position = [revision === finalRevision ? 3 * h : 0, 0, 5 + 5 * h]
    expected.parts.pip.rotation = [0, 0, revision === finalRevision ? -25 * h : 0]
    player.setTime(t)
    worst = Math.max(worst, verifyPose(model, expected, t))
  }
  return worst
}
async function check(home, temp, revision, images) {
  const { scene } = run(home, 'inspect', { revision })
  const { animation, ...rest } = scene
  const source = fixture()
  if (retake && revision === finalRevision) Object.assign(source.camera, settings.draft.camera)
  assert.deepEqual(rest, source)
  assert.equal(animation.duration, 1)
  assert.equal(animation.loop, false)
  const trackNames = ['parts.pip.position']
  if (revision === finalRevision) trackNames.push('parts.pip.rotation')
  assert.deepEqual(animation.tracks.map((t) => t.target).sort(), trackNames)
  for (const t of animation.tracks) {
    assert.equal(t.interpolation ?? 'linear', 'linear')
    assert.deepEqual(
      t.keys.map((k) => k.time),
      [0, 0.5, 1],
    )
  }
  const entries = readdirSync(join(home, 'renders')).filter(
    (s) =>
      s.startsWith('r' + revision + (retake && revision === 3 ? '-' : '-save-')) &&
      existsSync(join(home, 'renders', s, 'delivery.json')),
  )
  assert.equal(entries.length, 1)
  const file = (name) => join(home, 'renders', entries[0], name)
  const manifest = JSON.parse(readFileSync(file('delivery.json')))
  assert.equal(manifest.revision, revision)
  assert.deepEqual(JSON.parse(readFileSync(file('scene.json'))), scene)
  for (const name of ['scene.json', 'model.glb', 'render.png'])
    assert.equal(digest(file(name)), manifest.sha256[name])
  const png = digest(file('render.png'))
  assert.ok(images.includes(png), 'Missing visual check')
  const expected = retake
    ? settings.options
    : { width: 320, height: 240, samples: 8, time: 0.5, backend: 'cpu' }
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(manifest.request[key], value)
  const { motion = { fps: 30 }, ...still } = expected
  assert.equal(digest(run(temp, 'render', { revision, ...still }).png), png)
  const glb = digest(run(temp, 'export_glb', { revision, motion }).asset)
  const bundled = !!manifest.request.motion
  let asset = file('model.glb')
  if (!bundled) {
    const root = join(home, 'exports')
    asset = readdirSync(root)
      .map((id) => join(root, id, 'model.glb'))
      .find((path) => digest(path) === glb)
  } else assert.equal(manifest.request.motion.fps ?? 30, 30)
  assert.ok(asset)
  assert.equal(digest(asset), glb)
  return { revision, png, glb, bundled, worst: playback(await loadGlb(asset), revision) }
}
const args = process.argv.slice(retake ? 3 : 2)
assert.ok(args.length && args.length % 2 === 0)
const results = []
while (args.length) {
  const [home, log] = args.splice(0, 2)
  const events = readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  const images = []
  for (const { type, payload } of events) {
    if (type === 'event_msg' && payload.type === 'task_started') images.push([])
    if (type === 'response_item' && Array.isArray(payload.output))
      for (const item of payload.output)
        if (item.type === 'input_image')
          images.at(-1).push(hash(Buffer.from(item.image_url.split(',')[1], 'base64')))
  }
  const data = await usage(log, {
    timing: true,
    perTurn: retake,
    reasoning: true,
    expectedTurns: images.length,
  })
  const calls = readFileSync(join(home, 'calls'), 'utf8').trim().split('\n')
  const count = join(home, 'first-count')
  const split = existsSync(count) ? Number(readFileSync(count)) : calls.length
  const row = {
    ...data,
    effort: events.find((e) => e.type === 'turn_context').payload.effort,
    invocations: images.length === 1 ? [split] : [split, calls.length - split],
    errors: calls.filter((c) => !c.endsWith(' 0')).length,
    deliveries: [],
    passed: false,
  }
  const temp = mkdtempSync(join(tmpdir(), 'hop-'))
  try {
    cpSync(join(home, 'studio.sqlite'), join(temp, 'studio.sqlite'))
    assert.equal(calls[0], 'help 0')
    const head = run(home, 'inspect', { select: [] }).revision
    if (head === 2) {
      row.failure = 'No saved revision'
      continue
    }
    assert.equal(head, finalRevision)
    if (retake) {
      assert.equal(calls.slice(split).filter((c) => /^(edit|replace|restore) 0$/.test(c)).length, 1)
      const original = fixture()
      Object.assign(original.camera, settings.draft.camera)
      assert.deepEqual(run(home, 'inspect', { revision: 4 }).scene, {
        ...original,
        animation: settings.animation,
      })
      assert.deepEqual(run(home, 'inspect', { revision: 3 }).scene, {
        ...fixture(),
        animation: settings.animation,
      })
      assert.equal(calls.slice(0, split).filter((c) => /^(edit|replace|restore) 0$/.test(c)).length, 0)
    }
    assert.equal(images.length, 2)
    for (const revision of [3, finalRevision])
      row.deliveries.push(await check(home, temp, revision, images[revision === 3 ? 0 : 1]))
    assert.deepEqual(
      run(temp, 'restore', { base: finalRevision, revision: finalRevision - 1, label: 'Undo' }).scene,
      run(home, 'inspect', { revision: finalRevision - 1 }).scene,
    )
    row.passed =
      row.invocations.every((n) => n > 0 && n <= 10) && data.turnMs.every((ms) => ms <= 180000)
    if (!row.passed) row.failure = 'Budget exceeded'
  } finally {
    rmSync(temp, { recursive: true, force: true })
    results.push(row)
  }
}
assert.equal(new Set(results.map((r) => r.model + ' ' + r.effort)).size, 1)
console.log(JSON.stringify(results, null, 2))
if (results.some((r) => !r.passed)) process.exitCode = 1
