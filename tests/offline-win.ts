import { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { packageGame } from '../src/game.js'

export async function verifyOfflineWin(
  t: TestContext,
  frame: Parameters<typeof packageGame>[0],
  demo: Parameters<typeof packageGame>[2],
) {
  const { html } = await packageGame(frame, 1, demo)
  return verifyOfflinePlayback(t, html)
}
export async function verifyOfflinePlayback(t: TestContext, html: string) {
  const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(pathToFileURL(html).href)
  await page.getByRole('button', { name: 'Watch replay' }).click({ timeout: 10000 })
  await page.waitForFunction(() => document.body.dataset.status === 'won', null, { timeout: 20000 })
  assert.deepEqual(errors, [])
}
