import './isolated.js'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { velocityDriveChecks } from '../verification/velocity-drive.js'
import { checkContactSource } from '../src/physics/certificate.js'

test(
  'Lean checks integrated motor travel, momentum and transitions',
  { skip: !process.env.TEST_LEAN },
  async () => {
    const source = [
      await readFile(new URL('../verification/lean/VelocityDrive.lean', import.meta.url), 'utf8'),
    ]
    for await (const line of velocityDriveChecks()) source.push(line)
    assert.equal(source.filter((line) => line.startsWith('theorem ')).length, 8)
    assert.equal(source.filter((line) => line.startsWith('example ')).length, 12)
    const result = await checkContactSource(source.join('\n'))
    assert.equal(result.status, 'verified', JSON.stringify(result))
  },
)
