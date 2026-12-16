import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { before } from 'node:test'
import { fileURLToPath } from 'node:url'
import physics from '../examples/physics.json' with { type: 'json' }

const root = fileURLToPath(new URL('../', import.meta.url))
before(() => {
  execFileSync(process.execPath, ['tools/build-agent.mjs'], { cwd: root })
})

function workspace(t: test.TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'agent-build-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  function run(name: 'cli' | 'mcp', args: string[], input = '', source = false) {
    const entry = source
      ? ['--import', import.meta.resolve('tsx'), join(root, 'src', name + '.ts')]
      : [join(root, 'release/agent', name + '.mjs')]
    return JSON.parse(
      execFileSync(process.execPath, [...entry, ...args], {
        cwd,
        input,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        timeout: 30000,
        env: { ...process.env, AGENTIC3D_HOME: cwd },
      }),
    )
  }
  function call(name: string, args: object, flags: string[] = []) {
    const response = run(
      'mcp',
      flags,
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }) + '\n',
    )
    assert(response.result && !response.result.isError, JSON.stringify(response))
    return JSON.parse(response.result.content[0].text)
  }
  return { run, call }
}

test('built MCP and CLI advertise every source command and schema', (t) => {
  const { run, call } = workspace(t)
  const list = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\n'
  const flags = ['--compact', '--tools', 'inspect,edit']
  for (const args of [[], flags]) {
    const actual = run('mcp', args, list)
    assert(actual.result.tools.length)
    assert.deepEqual(actual, run('mcp', args, list, true))
  }
  for (const args of [['help'], ['--compact', 'help']]) {
    assert.deepEqual(run('cli', args), run('cli', args, '', true))
  }
  assert.deepEqual(
    call('describe_input', { command: 'edit', full: true }, flags),
    run('cli', ['help', 'edit']),
  )
})

test('built commands resolve assets and the Rust addon outside the checkout', (t) => {
  const { run, call } = workspace(t)
  assert.equal(call('authoring_guide', {}).guide, readFileSync(join(root, 'docs/COMPOSE.md'), 'utf8'))
  const scene = { ...physics, physics: { ...physics.physics, backend: 'native' } }
  const saved = run('cli', ['replace', '-'], JSON.stringify({ scene, base: 1, label: 'Physics' }))
  assert.equal(saved.revision, 2)
  const simulation = call('simulate', { steps: 16 })
  assert.match(simulation.backend, /^agentic3d-rigid/)
  assert.equal(simulation.frames.at(-1).step, 16)
})
