import { test } from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { compileCpu } from '../src/tracer.js'

test(
  'CPU BVH agrees with a linear scan for closest and bounded shadow rays',
  { skip: !process.env.TEST_RENDER },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'bvh-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const exe = join(dir, process.platform === 'win32' ? 'test.exe' : 'test')
    await compileCpu('tests/bvh.cpp', exe)
    const { stdout } = await promisify(execFile)(exe)
    t.diagnostic(stdout.trim())
  },
)
