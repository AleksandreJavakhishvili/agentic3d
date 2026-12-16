import { home } from './isolated.js'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { evaluate } from '../src/scene.js'

function brief(...args: string[]) {
  return execFileSync(process.execPath, ['tools/compose-brief.mjs', ...args], {
    encoding: 'utf8',
    stdio: 'pipe',
  })
}

test('starter uses the requested import depth and never writes the target', (t) => {
  assert.match(brief(), /from '\.\/src\/compose\.js'/)
  const dir = mkdtempSync(resolve('tests/brief-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const target = join(dir, 'model.ts')
  writeFileSync(target, 'existing')
  const code = brief(target)
  assert.match(code, /from '\.\.\/\.\.\/src\/compose\.js'/)
  assert.match(code, /tsx model.ts/)
  assert.equal(readFileSync(target, 'utf8'), 'existing')
  for (const path of ['../escape.ts', 'x.js', 'weird\nfile.ts', '--eval.ts'])
    assert.throws(() => brief(path), /Expected a .ts file/)
  assert.throws(() => brief('a.ts', 'b.ts'))
})

test('unmodified starter renders a portable assembly', { skip: !process.env.TEST_RENDER }, (t) => {
  const dir = mkdtempSync(resolve('tests/brief-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const script = join(dir, 'make.ts')
  writeFileSync(script, brief(script))
  execFileSync(process.execPath, ['--import', import.meta.resolve('tsx'), script], { cwd: home })
  const frame = evaluate(JSON.parse(readFileSync(join(home, 'scene.json'), 'utf8')))
  assert.equal(Object.keys(frame.model.objects).length, 3)
  assert.equal(PNG.sync.read(readFileSync(join(home, 'result.png'))).width, 1024)
})

test('motion starter exports and verifies a clip at the requested import depth', (t) => {
  const dir = mkdtempSync(resolve('tests/brief-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const script = join(dir, 'motion.ts')
  writeFileSync(script, brief('--motion', script))
  execFileSync(process.execPath, ['--import', import.meta.resolve('tsx'), script], { cwd: dir })
  const bytes = readFileSync(join(dir, 'result.glb'))
  const doc = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
  assert.equal(doc.animations[0].name, 'Sweep')
  assert.ok(doc.meshes.some((m: { name: string }) => m.name === 'pointer'))
  assert.equal(
    evaluate(JSON.parse(readFileSync(join(dir, 'scene.json'), 'utf8'))).scene.animation?.duration,
    2,
  )
})
