import { test } from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { compileCpu } from '../src/tracer.js'

for (const [suite, description] of [
  ['bvh', 'CPU BVH agrees with a linear scan for closest and bounded shadow rays'],
  ['fresnel', 'Split glass conserves energy and follows Snell’s law'],
])
  test(description, { skip: !process.env.TEST_RENDER }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), suite + '-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const exe = join(dir, process.platform === 'win32' ? 'test.exe' : 'test')
    await compileCpu(`tests/${suite}.cpp`, exe)
    const { stdout } = await promisify(execFile)(exe)
    t.diagnostic(stdout.trim())
  })
