import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { z } from 'zod'
import { commands } from '../src/commands.js'
import { compactSchema, selectedCommands } from '../src/discovery.js'
import { describeInput } from '../src/sdk.js'

test('compact discovery retains names, required fields and access to exact validators', () => {
  let full = 0,
    compact = 0
  for (const command of selectedCommands()) {
    const schema = z.toJSONSchema(commands[command].schema, { io: 'input' })
    const small = z.toJSONSchema(compactSchema(command), { io: 'input' })
    assert.deepEqual(Object.keys(small.properties!), Object.keys(schema.properties!), command)
    assert.deepEqual(small.required, schema.required, command)
    assert.deepEqual(describeInput({ command, full: true }).input, schema)
    full += JSON.stringify(schema).length
    compact += JSON.stringify(small).length
  }
  assert.ok(compact < full / 5)
  assert.throws(() => selectedCommands('inspect,missing'), /Unknown command/)
  assert.throws(() => selectedCommands(''), /Unknown command/)
  assert.throws(() => describeInput({ command: 'constructor' }), /Unknown command/)
  assert.throws(
    () => describeInput({ command: 'edit', path: 'changes.__proto__' }),
    /Unknown input path/,
  )
  assert.throws(
    () => describeInput({ command: 'render', path: 'changes.materials.*.unknown' }),
    /Unknown input path/,
  )
})

test('CLI lists a short catalog, resolves nested map and array paths and preserves compact output data', () => {
  const cli = (...args: string[]) =>
    execFileSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { encoding: 'utf8' })
  const catalog = JSON.parse(cli('--compact', 'help'))
  assert.deepEqual(Object.keys(catalog), Object.keys(commands))
  assert.equal(catalog.render, commands.render.description)
  const call = (...args: string[]) => JSON.parse(cli('--compact', 'help', ...args))
  assert.match(call('render').input.properties.changes.description, /describe_input/)
  assert.deepEqual(
    call('render', 'changes.materials.*').input,
    describeInput({ command: 'render', path: 'changes.materials.*', full: true }).input,
  )
  assert.equal(call('simulate', 'forces.*').input.properties.start.exclusiveMinimum, 0)
  const inspect = cli('--compact', 'inspect')
  assert.equal(inspect.trim().split('\n').length, 1)
  assert.deepEqual(JSON.parse(inspect), JSON.parse(cli('inspect')))
})
