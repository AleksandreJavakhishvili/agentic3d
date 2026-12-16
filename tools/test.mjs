import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'

const mode = process.argv[2]
const core = mode === 'core'
const flags = core
  ? { TEST_CORE: '1', TEST_CHROME: '1' }
  : mode === 'verify'
    ? { TEST_RENDER: '1', TEST_CHROME: '1', TEST_CAD_RING: '1' }
    : {}
const files = core
  ? ['rigid-rust', 'portable', 'drone', 'validation', 'particles', 'simulation'].map(
      (name) => name + '.test.ts',
    )
  : readdirSync('tests').filter((name) => name.endsWith('.test.ts'))
// The core suite runs two offline Chrome sessions, including software 3D.
// Keep them off each other's render budget on shared CI runners.
const scheduling = core && process.env.CI ? ['--test-concurrency=1'] : []
const result = spawnSync(
  process.execPath,
  ['--import', 'tsx', '--test', ...scheduling, ...files.map((name) => 'tests/' + name)],
  {
    stdio: 'inherit',
    env: { ...process.env, ...flags },
  },
)
if (result.error) throw result.error
process.exitCode = result.status ?? 1
