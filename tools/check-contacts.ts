import { readFile, stat } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { sha256 } from '../src/digest.js'
import { sceneSchema } from '../src/schema.js'
import { evaluate } from '../src/scene.js'
import { simulate } from '../src/physics.js'
import {
  checkContactPacket,
  diagnoseImpact,
  contactSource,
  contactCertificate,
} from '../src/physics/certificate.js'

async function observations(path: string) {
  if (!path) throw Error('Supply observations.json')
  const file = await stat(path)
  if (!file.isFile() || file.size > 1024 * 1024) throw Error('Expected a JSON file of at most 1 MiB')
  return readFile(path, 'utf8')
}

async function check(path: string, expected?: string, scenePath?: string) {
  const data = await observations(path)
  const packet = await contactSource(data)
  const { source, ...info } = packet
  if (expected !== undefined && expected !== info.sha256) throw Error('Observation SHA-256 mismatch')
  if (scenePath) {
    const scene = sceneSchema.parse(JSON.parse(await readFile(scenePath, 'utf8')))
    if (sha256(JSON.stringify(scene)) !== info.sceneSha256) throw Error('Replay scene SHA-256 mismatch')
    const tick = info.filter.tick
    const capture = contactCertificate(info.filter, tick)
    await simulate(evaluate(scene), tick, tick, capture.probes)
    const reproduced = capture.serialize(info.revision, scene)
    if (!isDeepStrictEqual(JSON.parse(data), JSON.parse(reproduced)))
      throw Error('Simulation did not reproduce the recorded observations')
  }
  const result = await checkContactPacket(packet)
  const output = JSON.stringify({ ...info, ...(scenePath ? { sceneReplayed: true } : {}), ...result })
  if (result.status === 'verified') console.log(output)
  else {
    console.error(output)
    process.exitCode = 1
  }
}

try {
  if (process.argv.length > 5) throw Error('Expected observations.json [SHA256 [scene.json]]')
  if (process.argv[2] === '--diagnose') {
    const data = await observations(process.argv[3])
    console.log(
      JSON.stringify(
        diagnoseImpact(data, process.argv[4] === undefined ? undefined : JSON.parse(process.argv[4])),
      ),
    )
  } else await check(process.argv[2], process.argv[3], process.argv[4])
} catch (error) {
  const e = error as Error & { stdout?: string; stderr?: string }
  console.error(
    JSON.stringify({ status: 'failed', message: (e.stdout || e.stderr || e.message).slice(0, 2000) }),
  )
  process.exitCode = 1
}
