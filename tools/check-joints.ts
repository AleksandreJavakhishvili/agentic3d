import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { sha256 } from '../src/digest.js'
import { readObservationFile } from '../src/physics/certificate.js'
import { jointPacket } from '../src/physics/joint-packet.js'
import { captureJointData, replayJointData } from '../src/physics/joint-replay.js'

async function check() {
  const [path, when, folder, ...extra] = process.argv.slice(2)
  let data: string
  if (path === '--replay') {
    if (!folder || extra.length > 1)
      throw Error('Expected --replay observations.json SHA256 [scene.json]')
    data = await readObservationFile(when)
    if (sha256(data) !== folder) throw Error('Joint observation SHA-256 mismatch')
  } else {
    const tick = Number(when)
    if (!path || !folder || !Number.isInteger(tick) || tick < 1 || tick > 10000 || extra.length)
      throw Error('Expected scene.json tick (1..10000) new-output-folder')
    data = await captureJointData(JSON.parse(await readFile(path, 'utf8')), tick)
  }
  let result
  if (path === '--replay' && extra[0]) {
    result = await replayJointData(data, JSON.parse(await readFile(extra[0], 'utf8')), true)
  } else {
    const { source, report } = await jointPacket(data)
    if (path !== '--replay') {
      await mkdir(folder)
      await writeFile(join(folder, 'observations.json'), data, { flag: 'wx' })
      await writeFile(join(folder, 'Observed.lean'), source, { flag: 'wx' })
    }
    result = await report(true)
  }
  console.log(JSON.stringify(result))
  if (result.status !== 'verified') process.exitCode = 1
}
check().catch((e) => {
  console.error(JSON.stringify({ status: 'failed', message: e.message }))
  process.exitCode = 1
})
