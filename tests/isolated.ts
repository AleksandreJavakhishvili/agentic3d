// Import before any application module. Node runs test files in separate processes.
import { after } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
export const home = mkdtempSync(join(tmpdir(), 'ex-test-'))
process.env.EXPLORATIUM_HOME = home
const { local } = await import('../src/workspace.js')
if (local !== home) throw Error('Workspace loaded before test isolation')
after(() => rmSync(home, { recursive: true, force: true }))
