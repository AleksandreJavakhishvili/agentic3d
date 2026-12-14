import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { sha256 } from '../src/digest.js'
import { simulate } from '../src/physics.js'
import { evaluate } from '../src/sdk.js'
import { readObservationFile } from '../src/physics/certificate.js'
import { jointPacket, jointRecording } from '../src/physics/joint-packet.js'
import { createSession, runInputs } from '../src/game/session.js'

async function capture(
  path: string,
  tick: number,
  packet?: Awaited<ReturnType<typeof jointPacket>>['packet'],
) {
  const scene = JSON.parse(await readFile(path, 'utf8'))
  const frame = evaluate({ ...scene, physics: { ...scene.physics, backend: 'native' } })
  const throughTick = packet?.throughTick ?? tick
  const recording = jointRecording(frame, { tick, throughTick }, packet?.inputs, packet?.version)
  const onJointSolve = recording.observer
  if (packet?.inputs) {
    const session = await createSession(frame, { onJointSolve, event() {}, rule() {} })
    try {
      runInputs(session, packet.inputs)
      return recording.data(session.snapshot().ticks)
    } finally {
      session.free()
    }
  }
  await simulate(frame, throughTick, throughTick, { onJointSolve })
  return recording.data(throughTick)
}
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
    data = await capture(path, tick)
  }
  const { packet, source, report } = await jointPacket(data)
  const sceneReplayed = path === '--replay' && !!extra[0]
  if (sceneReplayed && (await capture(extra[0], packet.tick, packet)) !== data)
    throw Error('Scene replay did not reproduce observations')
  if (path !== '--replay') {
    await mkdir(folder)
    await writeFile(join(folder, 'observations.json'), data, { flag: 'wx' })
    await writeFile(join(folder, 'Observed.lean'), source, { flag: 'wx' })
  }
  const result = await report(true, sceneReplayed)
  console.log(JSON.stringify(result))
  if (result.status !== 'verified') process.exitCode = 1
}
check().catch((e) => {
  console.error(JSON.stringify({ status: 'failed', message: e.message }))
  process.exitCode = 1
})
