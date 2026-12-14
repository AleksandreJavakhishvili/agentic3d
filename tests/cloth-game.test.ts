import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { skyChimes } from '../examples/sky-chimes.js'
import nativeDemo from '../examples/replays/sky-chimes-native.json' with { type: 'json' }
import demo from '../examples/replays/sky-chimes.json' with { type: 'json' }
import { evaluate, openStudio } from '../src/sdk.js'
import { gameFrames, freezeGame } from '../src/game/capture.js'
import { createSession, replay } from '../src/game/session.js'
import { packageGame } from '../src/game.js'
import { worldMesh } from '../src/world-geometry.js'

const scene = skyChimes()
const frame = evaluate(scene)
const idle = { x: 0, y: 0 }
const rapierDemo = demo
for (const backend of ['rapier', 'native'] as const) {
  const scene = skyChimes()
  scene.physics!.backend = backend
  const frame = evaluate(scene)
  const demo = backend === 'native' ? nativeDemo : rapierDemo
  const winTick = backend === 'native' ? 286 : 281
  test(
    backend + ' cloth gates jumping, scores a replay and lets a missed jump reach the floor',
    async () => {
      const result = await replay(frame, demo.inputs)
      assert.equal(result.status, 'won')
      assert.equal(result.score, 3)
      assert.equal(result.ticks, winTick)
      assert.ok(result.cloth!.net.maxDisplacementMm > 0)
      assert.ok(!('positions' in result))
      const miss = await replay(frame, [{ x: 1, y: 0, action: true, ticks: 160 }])
      assert.equal(miss.status, 'lost')
      assert.ok(!miss.events.some((e) => e.type === 'impulse'))
      assert.ok(miss.events.some((e) => e.type === 'contact' && e.entity === 'floor'))
    },
  )
  test(backend + ' a contact rule can release the marble by filtering cloth collisions', async () => {
    const game = scene.game!
    assert.ok('mode' in game && game.mode === 'sandbox')
    const rule = {
      on: { type: 'contact', entity: 'net', other: 'marble' },
      actions: [{ type: 'collisions', target: 'net', collidesWith: [] }],
    }
    const variant = evaluate({ ...scene, game: { ...game, rules: [rule, ...game.rules] } })
    const result = await replay(variant, [{ ...idle, ticks: 90 }])
    assert.equal(result.status, 'lost')
    assert.deepEqual(result.collisionOverrides?.net, [])
    assert.ok(result.events.some((e) => e.type === 'collisions' && e.entity === 'net'))
  })
  test(
    backend + ' offline WebGL draws captured cloth and strands and wins at the same tick',
    { skip: !process.env.TEST_CHROME },
    async (t) => {
      const moving = structuredClone(scene)
      moving.fibers = {
        tuft: {
          source: 'marble',
          length: 2,
          radius: 0.1,
          count: 17,
          variation: 0,
          bend: 0,
          spread: 0.1,
          seed: 2,
          dynamics: { frequencyHz: 8, damping: 8, selfCollision: true },
        },
      }
      const { html } = await packageGame(evaluate(moving), 1, demo)
      const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
      t.after(() => browser.close())
      const page = await browser.newPage({ offline: true, viewport: { width: 640, height: 480 } })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.addInitScript({
        content: `
 let draw,now=0
 window.requestAnimationFrame=fn=>{draw=fn;return 1}
 performance.now=()=>now
 window.advance=n=>{for(let i=0;i<n;i++)draw(now+=100)}
 // Inspect actual GPU uploads instead of relying on score alone.
 const upload=WebGL2RenderingContext.prototype.bufferSubData
 WebGL2RenderingContext.prototype.bufferSubData=function(target,offset,data,...args){
  if(data.length===357&&Math.hypot(data[0],data[1],data[2])>2)window.tuft=Array.from(data)
  if(data.length===507&&data[0]===-.5)window.net=Array.from(data)
  return upload.call(this,target,offset,data,...args)
 }`,
      })
      await page.goto(pathToFileURL(html).href)
      await page.waitForFunction(() => document.body.dataset.status === 'paused', null, {
        polling: 50,
        timeout: 12000,
      })
      await page.evaluate(() => document.getElementById('continue')!.click())
      const upload = (await page.evaluate('window.advance(2);window.net')) as number[]
      const tuft = (await page.evaluate('window.tuft')) as number[]
      for await (const sample of gameFrames(moving, demo, [24])) {
        const { objects, meshes } = sample.model
        const tips = meshes[objects.tuft.mesh].positions
        assert.equal(tuft?.length, tips.length)
        assert.ok(tuft.every((v, i) => Math.abs(v - tips[i]) < 1e-5))
        const expected = meshes[objects.net.mesh].positions
        assert.equal(upload?.length, expected.length)
        assert.ok(upload.every((v, i) => Math.abs(v - expected[i]) < 1e-5))
      }
      await page.evaluate('window.advance(26)')
      assert.equal(await page.getAttribute('body', 'data-status'), 'won')
      assert.ok((await page.innerText('#recording')).includes(winTick + ' ticks'))
      assert.deepEqual(errors, [])
    },
  )
}
test('agent trace, visual snapshots, frozen scenes and terminal holds agree', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', { select: [] })).revision,
    label: 'Sky Chimes',
    scene,
  })
  const trace = await studio.call('trace_game', {
    revision,
    ...demo,
    watch: ['net'],
    stop: { kind: 'contact', phase: 'begin', pair: ['net', 'marble'] },
  })
  const tick = trace.breakpoint!.tick
  const session = await createSession(frame)
  t.after(() => session.free())
  for (let i = 0; i < tick; i++) session.step(idle)
  const snap = session.visualSnapshot()
  assert.deepEqual(trace.samples.at(-1)!.objects.net.cloth, snap.cloth!.net)
  const frozen = evaluate(await freezeGame(scene, { ...demo, tick }))
  const frames = []
  for await (const f of gameFrames(scene, demo, [tick, 281, 300])) frames.push(f)
  const mesh = frames[0].model.objects.net.mesh
  assert.deepEqual(frames[0].model.meshes[mesh].positions, snap.positions!.net)
  const held = worldMesh(frozen.model, 'net').points
  assert.ok(worldMesh(frames[0].model, 'net').points.every((p, i) => p.distanceTo(held[i]) < 1e-5))
  assert.deepEqual(frames[1].model, frames[2].model)
  assert.ok(!frames[2].model.objects.east)
  assert.ok(frame.model.meshes[mesh].positions.every((v, i) => i % 3 !== 2 || v === 0))
})
test(
  'the browser inspector receives sampled vertices and exposes the same cloth measurements',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', { select: [] })).revision,
      label: 'Sky Chimes',
      scene,
    })
    const tick = 30
    const options = { revision, watch: ['net'], width: 400, height: 300 }
    const observed = await studio.call('observe_game', { ...options, replay: { ...demo, tick } })
    const result = await replay(frame, [
      { ...idle, ticks: 29 },
      { ...idle, action: true, ticks: 1 },
    ])
    assert.deepEqual(observed.cloth, result.cloth)
    assert.ok(observed.observations.net.visiblePixels > 0)
    assert.ok(observed.cloth!.net.minMm[2] < 26)
  },
)

test('a game pad regains its fibers when the contact box disappears', async (t) => {
  const { pickPlace } = await import('../examples/pick-place.js')
  const grip = pickPlace('native')
  const variant = evaluate({
    ...grip,
    fibers: {
      pile: {
        source: 'left',
        compressAgainst: 'block',
        length: 3,
        radius: 0.11,
        count: 16,
        variation: 0,
        spread: 0,
        bend: 0,
        mask: { axis: [1, 0, 0], minDot: 0.99 },
      },
    },
    game: {
      mode: 'sandbox',
      player: 'left',
      instructions: 'Release on Action',
      goal: 1,
      entities: {},
      rules: [{ on: { type: 'action' }, actions: [{ type: 'enable', target: 'block', value: false }] }],
    },
  })
  const run = await createSession(variant)
  t.after(() => run.free())
  for (let i = 0; i < 48; i++) run.step(idle)
  const tips = () => run.visualSnapshot().positions!.pile.filter((_, i) => i % 21 === 18)
  assert.ok(tips().every((v) => Math.abs(v - 4) < 0.01))
  run.step({ ...idle, action: true })
  assert.ok(tips().every((v) => v === 7))
})

test('sheets accept contact rules but reject rigid-only actions', () => {
  const game = scene.game!
  assert.ok('mode' in game && game.mode === 'sandbox')
  for (const action of [
    { type: 'impulse', target: 'net', vector: [0, 0, 1] },
    { type: 'enable', target: 'net', value: false },
  ]) {
    assert.throws(
      () =>
        evaluate({
          ...scene,
          game: { ...game, rules: [{ on: { type: 'action' }, actions: [action] }] },
        }),
      /Missing body|collisions/,
    )
  }
})
