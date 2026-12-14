import { readFile, stat } from 'node:fs/promises'
import { checkContactSource, contactSource } from '../src/physics/certificate.js'

async function check(path: string, expected?: string) {
  if (!path) throw Error('Supply observations.json and optionally its expected SHA-256')
  const file = await stat(path)
  if (!file.isFile() || file.size > 1024 * 1024) throw Error('Expected a JSON file of at most 1 MiB')
  const { source, ...info } = await contactSource(await readFile(path, 'utf8'))
  if (expected !== undefined && expected !== info.sha256) throw Error('Observation SHA-256 mismatch')
  const result = await checkContactSource(source, info.formulaChecks)
  const output = JSON.stringify({ ...info, ...result })
  if (result.status === 'verified') console.log(output)
  else {
    console.error(output)
    process.exitCode = 1
  }
}

try {
  await check(process.argv[2], process.argv[3])
} catch (error) {
  const e = error as Error & { stdout?: string; stderr?: string }
  console.error(
    JSON.stringify({ status: 'failed', message: (e.stdout || e.stderr || e.message).slice(0, 2000) }),
  )
  process.exitCode = 1
}
