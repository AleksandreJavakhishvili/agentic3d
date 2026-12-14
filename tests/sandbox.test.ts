import crossing from '../examples/crossing.json' with { type: 'json' }
import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { createSession, evaluate, openStudio, sceneSchema } from '../src/sdk.js'
import { packageGame, playGame } from '../src/game.js'
import source from '../examples/orchard.json' with { type: 'json' }

const route = [
  { x: 0, y: 1, ticks: 190 },
  { x: 1, y: 0, ticks: 300 },
  { x: 0, y: -1, ticks: 60 },
  { x: 0, y: -1, action: true, ticks: 100 },
]
const idle = { x: 0, y: 0 }
for (const backend of ['native', 'rapier'] as const) {
  test(backend + ' Tidal Crossing rewards a timed start and detects gate contacts', async () => {
    const frame = evaluate({ ...crossing, physics: { ...crossing.physics, backend } })
    const right = { x: 1, y: 0, ticks: 540 }
    assert.partialDeepStrictEqual(await playGame(frame, [right]), { status: 'lost' })
    const route = [{ ...idle, ticks: 120 }, right]
    const result = await playGame(frame, route)
    assert.partialDeepStrictEqual(result, { status: 'won', score: 1 })
    assert.deepEqual(await playGame(frame, route), result)
  })
  const frame = evaluate({ ...source, physics: { ...source.physics, backend } })
  test(backend + ' opens the gate and clears the rail only with a jump', async () => {
    const miss = await playGame(
      frame,
      route.map((m) => ({ ...m, action: false })),
    )
    assert.partialDeepStrictEqual(miss, { won: false, score: 3 })
    const result = await playGame(frame, route)
    assert.partialDeepStrictEqual(result, {
      won: true,
      status: 'won',
      score: 4,
      hidden: ['sun0_core', 'door', 'sun1_core', 'sun2_core', 'sun3_core'],
    })
    assert.deepEqual(result, await playGame(frame, route))
  })
  test(backend + ' accepts one impulse while grounded and releases a session safely', async () => {
    const run = await createSession(frame)
    for (let i = 0; i < 20; i++) run.step(idle)
    for (let i = 0; i < 28; i++) run.step({ ...idle, action: i !== 9 })
    const snapshot = run.snapshot()
    assert.equal(snapshot.events.filter((e) => e.type === 'impulse').length, 1)
    assert.ok(snapshot.transforms.moon[14] > 8)
    snapshot.transforms.moon[14] = -1
    assert.ok(run.snapshot().transforms.moon[14] > 8)
    run.free()
    run.free()
    assert.throws(() => run.step(idle), /closed/)
  })
  test(
    backend + ' standalone keyboard route and restart work offline',
    { skip: !process.env.TEST_CHROME },
    async (t) => {
      const { html } = await packageGame(frame, 1)
      const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
      t.after(() => browser.close())
      const page = await browser.newPage({ offline: true, viewport: { width: 700, height: 520 } })
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('request', (req) => {
        if (req.url() !== pathToFileURL(html).href) errors.push(req.url())
      })
      // Advance only the presentation clock. The real input handlers, physics,
      // WebGL renderer and action bindings all run in the packaged browser.
      await page.addInitScript({
        content: `
       let draw,clock=0
       window.requestAnimationFrame=fn=>{draw=fn;return 1}
       window.advance=count=>{
        for(let i=0;i<count;i++){
          clock=Math.max(performance.now(),clock+101)
          draw(clock)
        }
       }`,
      })
      await page.goto(pathToFileURL(html).href)
      const wait = async (phase: string) =>
        page.waitForFunction((phase) => document.body.dataset.status === phase, phase, {
          polling: 50,
          timeout: 12000,
        })
      await wait('playing')
      const advance = (n: number) =>
        page.evaluate((n) => (window as Window & { advance?: (n: number) => void }).advance!(n), n)
      await page.keyboard.press('p')
      await wait('paused')
      await page.keyboard.press('p')
      await wait('playing')
      await page.keyboard.down('ArrowUp')
      await advance(18)
      await page.keyboard.up('ArrowUp')
      await page.keyboard.down('ArrowRight')
      await advance(26)
      await page.keyboard.up('ArrowRight')
      assert.equal(await page.textContent('#score'), '3')
      await page.keyboard.down('ArrowDown')
      await advance(5)
      await page.keyboard.press('Space')
      await advance(10)
      await wait('won')
      await page.keyboard.up('ArrowDown')
      await page.keyboard.press('r')
      await wait('playing')
      assert.equal(await page.textContent('#score'), '0')
      assert.deepEqual(errors, [])
    },
  )
}
test('contact start, conditional timers and reset support non-player bodies', async () => {
  const game = {
    ...source.game,
    rules: [
      {
        on: { type: 'contact', entity: 'moon', other: 'deck' },
        actions: [{ type: 'score', amount: 1 }],
      },
      {
        on: { type: 'timer', ticks: 3 },
        once: true,
        minScore: 1,
        actions: [{ type: 'reset', target: 'moss0_rock' }],
      },
      { on: { type: 'timer', ticks: 10 }, minScore: 1, actions: [{ type: 'finish', status: 'lost' }] },
    ],
  }
  const bumper = source.prefabs.bumper
  const prefabs = {
    ...source.prefabs,
    bumper: { ...bumper, bodies: { rock: { type: 'dynamic', shape: 'sphere' } } },
  }
  const result = await playGame(evaluate({ ...source, prefabs, game }), [{ ...idle, ticks: 20 }])
  assert.partialDeepStrictEqual(result, { status: 'lost', ticks: 10, score: 1 })
})
test('invalid game rules fail before storage and the SDK accepts a valid scene', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('inspect', {})
  const scene = sceneSchema.parse(source)
  await assert.rejects(
    studio.call('replace', {
      base,
      label: 'bad player',
      scene: { ...scene, game: { ...source.game, player: 'missing' } as typeof scene.game },
    }),
    /Unknown entity/,
  )
  const { revision } = await studio.call('replace', { base, label: 'orchard', scene })
  const result = await studio.call('play', { inputs: route })
  assert.partialDeepStrictEqual(result, { won: true })
  assert.equal((await studio.call('inspect', {})).revision, revision)
})

test('a moving body crossing a tiny sensor between ticks causes one enter and one exit', async () => {
  const scene = {
    ...source,
    physics: {
      ...source.physics,
      gravity: [0, 0, 0],
      bodies: { moon: { type: 'dynamic', shape: 'sphere', velocity: [120, 0, 0] } },
    },
    parts: { ...source.parts, beam: { ...source.parts.moon, position: [-47.5, -28, 3] } },
    game: {
      ...source.game,
      entities: { beam: { sensor: { radius: 0.05 } } },
      rules: ['enter', 'exit'].map((type) => ({
        on: { type, entity: 'beam' },
        actions: [{ type: 'score', amount: 1 }],
      })),
    },
  }
  const result = await playGame(evaluate(scene), [{ ...idle, ticks: 2 }])
  assert.partialDeepStrictEqual(result, { score: 2, status: 'playing' })
})

test('trace stops after a whole tick and preserves the winning route on both solvers', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  for (const backend of ['native', 'rapier']) {
    const { revision: base } = await studio.call('inspect', {})
    const scene = sceneSchema.parse({ ...source, physics: { ...source.physics, backend } })
    const { revision } = await studio.call('replace', { base, label: 'trace ' + backend, scene })
    const args = { revision, inputs: route, watch: ['moon', 'sun0_core', 'door'], stride: 600 }
    const gate = await studio.call('trace_game', { ...args, stop: { kind: 'rule', index: 2 } })
    const end = gate.samples.at(-1)!
    assert.equal(end.tick, gate.breakpoint?.tick)
    assert.equal(end.score, 1)
    assert.equal(end.objects.door.visible, false)
    assert.equal(end.objects.sun0_core.visible, false)
    assert.equal(gate.samples[0].objects.door.visible, true)
    const full = await studio.call('trace_game', args)
    const final = full.samples.at(-1)!
    assert.equal(final.status, 'won')
    assert.equal(full.rules[0].fired, 1)
    assert.partialDeepStrictEqual(await studio.call('play', { revision, inputs: route }), {
      ticks: final.tick,
      transforms: { moon: final.objects.moon.matrix },
    })
    const event = await studio.call('trace_game', {
      ...args,
      stop: { kind: 'event', type: 'disabled', entity: 'door' },
    })
    assert.deepEqual(event.samples, gate.samples)
    assert.equal((await studio.call('inspect', {})).revision, revision)
  }
})

test('trace paginates beyond session history and diagnoses blocked rules', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('inspect', {})
  const trigger = { on: { type: 'timer', ticks: 1 }, actions: [{ type: 'score', amount: 1 }] }
  const scene = sceneSchema.parse({
    ...source,
    game: {
      ...source.game,
      goal: 1000,
      rules: [
        trigger,
        { ...trigger, once: true },
        { ...trigger, minScore: 700 },
        { ...trigger, touching: ['moon', 'door'] },
      ],
    },
  })
  const { revision } = await studio.call('replace', { base, label: 'rules', scene })
  const args = { revision, inputs: [{ ...idle, ticks: 80 }] }
  const full = await studio.call('trace_game', { ...args, limit: 2048 })
  assert.ok(full.count > 128)
  assert.equal(full.rules[1].once, 79)
  assert.equal(full.rules[2].minScore, 80)
  assert.equal(full.rules[3].touching, 80)
  const page = await studio.call('trace_game', { ...args, limit: 17 })
  const next = await studio.call('trace_game', { ...args, offset: page.nextOffset!, limit: 2048 })
  assert.deepEqual([...page.timeline, ...next.timeline], full.timeline)
  assert.equal(next.nextOffset, null)
  const stopped = await studio.call('trace_game', {
    ...args,
    limit: 1,
    stop: { kind: 'rule', index: 1, decision: 'once' },
  })
  assert.equal(stopped.breakpoint?.tick, 2)
  assert.equal(stopped.samples.at(-1)?.score, 3)
  await assert.rejects(studio.call('trace_game', { ...args, watch: ['missing'] }), /Unknown entity/)
  await assert.rejects(
    studio.call('trace_game', { ...args, stop: { kind: 'rule', index: 4 } }),
    /Unknown rule/,
  )
})
