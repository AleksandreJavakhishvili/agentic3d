import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { jointVersion, latestJointVersion, type JointVersion } from '../src/physics/joint-certificate.js'
import { sha256 } from '../src/digest.js'
import { evaluate, openPhysics, jointSource, type JointSolve } from '../src/sdk.js'
import { checkContactSource, readObservationFile } from '../src/physics/certificate.js'

async function capture(path: string, tick: number, version: JointVersion = latestJointVersion) {
  const scene = JSON.parse(await readFile(path, 'utf8'))
  const frame = evaluate({ ...scene, physics: { ...scene.physics, backend: 'native' } })
  const samples: JointSolve[] = []
  let current = 0
  const w = await openPhysics(frame, {
    onJointSolve: (sample) => {
      if (current !== tick) return
      if (version < 4) for (const r of sample.joints) delete r.setup
      if (version < 3) for (const r of sample.joints) delete r.mounts
      if (version === 1) for (const r of sample.joints) delete r.control
      samples.push(sample)
    },
  })
  try {
    for (current = 1; current <= tick; current++) w.step()
  } finally {
    w.free()
  }
  return JSON.stringify({
    version,
    tick,
    backend: 'native',
    sceneSha256: sha256(JSON.stringify(frame.scene)),
    samples,
  })
}
async function check() {
  const [path, when, folder, ...extra] = process.argv.slice(2)
  let data: string
  if (path === '--replay') {
    data = await readObservationFile(when)
    if (!folder || extra.length > 1)
      throw Error('Expected --replay observations.json SHA256 [scene.json]')
    if (sha256(data) !== folder) throw Error('Joint observation SHA-256 mismatch')
  } else {
    const tick = Number(when)
    if (!path || !folder || !Number.isInteger(tick) || tick < 1 || tick > 10000 || extra.length)
      throw Error('Expected scene.json tick (1..10000) new-output-folder')
    data = await capture(path, tick)
    if (Buffer.byteLength(data) > 1024 * 1024) throw Error('Joint evidence exceeds 1 MiB')
  }
  const packet = JSON.parse(data)
  if (
    !jointVersion.safeParse(packet.version).success ||
    packet.backend !== 'native' ||
    !Number.isSafeInteger(packet.tick) ||
    packet.tick > 10000 ||
    packet.tick < 1
  )
    throw Error('Invalid joint packet')
  const sceneReplayed = path === '--replay' && !!extra[0]
  if (sceneReplayed && (await capture(extra[0], packet.tick, packet.version)) !== data)
    throw Error('Scene replay did not reproduce observations')
  const source = await jointSource(packet.samples, packet.version)
  if (path !== '--replay') {
    await mkdir(folder)
    await writeFile(join(folder, 'observations.json'), data, { flag: 'wx' })
    await writeFile(join(folder, 'Observed.lean'), source, { flag: 'wx' })
  }
  const result = await checkContactSource(source)
  const mountCount = packet.samples.reduce((n: number, s: JointSolve) => n + s.joints.length, 0)
  const controlChecks = packet.samples.reduce(
    (n: number, s: JointSolve) => n + s.joints.filter((j) => j.control).length,
    0,
  )
  console.log(
    JSON.stringify({
      tick: packet.tick,
      backend: 'native',
      version: packet.version,
      solves: packet.samples.length,
      controlChecks,
      ...(packet.version >= 3 ? { geometryChecks: mountCount } : {}),
      ...(packet.version >= 4 ? { setupChecks: mountCount } : {}),
      ...(packet.version >= 5
        ? {
            reactionChecks: packet.samples.reduce(
              (n: number, s: JointSolve) => n + s.bodies.filter((b) => b.rotationAxis).length,
              0,
            ),
          }
        : {}),
      inertiaChecks: controlChecks,
      sceneReplayed,
      sha256: sha256(data),
      leanSha256: sha256(source),
      ...result,
    }),
  )
  if (result.status !== 'verified') process.exitCode = 1
}
check().catch((e) => {
  console.error(JSON.stringify({ status: 'failed', message: e.message }))
  process.exitCode = 1
})
