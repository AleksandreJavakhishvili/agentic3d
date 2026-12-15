import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { _electron } from 'playwright-core'

const name = 'Agentic3D Game'
const binary = {
  darwin: name + '.app/Contents/MacOS/' + name,
  win32: name + '.exe',
  linux: name,
}[process.platform]
const executablePath = resolve(
  import.meta.dirname,
  process.argv[2] ?? '../release',
  name + '-' + process.platform + '-' + process.arch,
  binary,
)
// Hosted runners can have a display but no GPU. Only change the test launch.
const app = await _electron.launch({
  executablePath,
  args: process.env.TEST_SOFTWARE_GL === '1' ? ['--enable-unsafe-swiftshader'] : [],
  chromiumSandbox: true,
  timeout: 15000,
})
try {
  const page = await app.firstWindow({ timeout: 10000 })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('ERR_BLOCKED_BY_CLIENT'))
      console.error(m.text().slice(0, 400))
  })
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
  await page.getByRole('button', { name: 'Watch replay' }).click()
  await page.waitForFunction(() => document.body.dataset.status === 'won')
  console.log('Won', await page.title())
  const native = await app.evaluate(() =>
    process.report.getReport().sharedObjects.some((path) => path.endsWith('agentic3d_rigid.node')),
  )
  console.log('Native rigid addon loaded:', native)
  if (process.argv.includes('--native')) assert.ok(native)
  await page.evaluate(() => document.querySelector('#restart').click())
  await page.waitForFunction(() => document.body.dataset.status === 'playing')
  await page.keyboard.down('ArrowRight')
  await page.keyboard.press('p')
  await page.keyboard.up('ArrowRight')

  await page.waitForFunction(() => document.body.dataset.status === 'paused')
  assert.equal(
    await page.evaluate(() =>
      fetch('https://example.invalid/').then(
        () => false,
        () => true,
      ),
    ),
    true,
  )
  assert.deepEqual(errors, [])
} finally {
  await app.close()
}
