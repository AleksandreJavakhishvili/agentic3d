import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { pathToFileURL } from 'node:url'
import { evaluate } from '../src/scene.js'
import { packageGame, playGame } from '../src/game.js'
import source from '../examples/sunskip.json' with { type: 'json' }
import { flight } from '../src/game/flight.js'

const frame = evaluate(source)
const idle = { x: 0, y: 0, ticks: 600 }
test('flight inputs control bank and climb, missing the course loses and freezes scoring', () => {
  const start = playGame(frame, [{ x: 1, y: 1, ticks: 60 }]) as { x: number; z: number }
  assert.ok(start.x > 8 && start.z > 12)
  const loss = playGame(frame, Array(6).fill(idle))
  assert.partialDeepStrictEqual(loss, { won: false, finished: true, passed: 18 })
  assert.deepEqual(loss, playGame(frame, Array(8).fill(idle)))
})
test('flight validates gate geometry, order and objectives', () => {
  const game = source.game
  assert.throws(() => evaluate({ ...source, game: { ...game, goal: 19 } }), /goal/)
  assert.throws(
    () => evaluate({ ...source, game: { ...game, gates: [...game.gates].reverse() } }),
    /ascending/,
  )
  assert.throws(
    () =>
      evaluate({
        ...source,
        parts: { ...source.parts, ring0: { ...source.parts.ring0, dimensions: [10, 0.34, 10] } },
      }),
    /circular/,
  )
})
test('a perfect route can be planned with only agent observations and replayed', () => {
  const inputs: (typeof idle)[] = []
  for (let i = 0; i < 18; i++) {
    const s = playGame(frame, inputs) as {
      next: { x: number; y: number; z: number }
      x: number
      y: number
      z: number
      passed: number
    }
    assert.equal(s.passed, i)
    const seconds = (s.next.y - s.y) / (source.game.speed * (1 + (0.38 * i) / 18))
    const ticks = Math.ceil(seconds * 60 + 1e-6)
    inputs.push({
      ticks,
      x: (s.next.x - s.x) / ((ticks / 60) * source.game.speed * 0.52),
      y: (s.next.z - s.z) / ((ticks / 60) * source.game.speed * 0.39),
    })
  }
  inputs.push(idle)
  const win = playGame(frame, inputs)
  assert.partialDeepStrictEqual(win, { finished: true, hits: 18, bestStreak: 18, won: true })
  assert.deepEqual(win, playGame(frame, inputs))
})
test('gate crossing is swept between ticks', () => {
  const run = flight({
    player: 'player',
    goal: 1,
    spawn: [0, 0, 7],
    speed: 60,
    gates: [{ id: 'a', x: 0.0364, y: 0.5, z: 7, radius: 0.001 }],
  })
  run.step(1, 0)
  assert.equal(run.state.hits, 1)
})
test(
  'packaged flight works offline with start, pause, replay, win and loss',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const scene = { ...source, game: { ...source.game, gates: ['ring0'], goal: 1, speed: 40 } }
    const { html } = await packageGame(evaluate(scene), 1)
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({
      offline: true,
      hasTouch: true,
      viewport: { width: 440, height: 640 },
    })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (req) => {
      if (req.url() !== pathToFileURL(html).href) errors.push(req.url())
    })
    await page.goto(pathToFileURL(html).href)
    await page.tap('#go')
    await page.keyboard.press('p')
    await page.waitForSelector('body[data-phase=paused]', { state: 'attached' })
    await page.tap('#go')
    await page.waitForSelector('body[data-phase=end]', { state: 'attached' })
    assert.equal(await page.innerText('#kicker'), 'PERFECT FLIGHT')
    await page.keyboard.press('r')
    await page.keyboard.down('ArrowRight')
    await page.waitForSelector('body[data-phase=end]', { state: 'attached' })
    assert.match(await page.innerText('#kicker'), /TRY AGAIN/i)
    assert.deepEqual(errors, [])
  },
)
