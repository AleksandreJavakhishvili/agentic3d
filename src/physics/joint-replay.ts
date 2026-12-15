import { readFile, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { sha256 } from '../digest.js'
import { simulate } from '../physics.js'
import { evaluate } from '../scene.js'
import { createSession, runInputs } from '../game/session.js'
import { packetReference, readWorkspacePacket } from './certificate.js'
import { jointRecording, jointPacket } from './joint-packet.js'

export async function captureJointData(
  scene: Record<string, unknown>,
  tick: number,
  packet?: Awaited<ReturnType<typeof jointPacket>>['packet'],
) {
  const frame = evaluate({ ...scene, physics: { ...(scene.physics as object), backend: 'native' } })
  const throughTick = packet?.throughTick ?? tick
  const recording = jointRecording(
    frame,
    { tick, throughTick, poseLimits: packet?.poseLimits },
    packet?.inputs,
    packet?.version,
  )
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

export async function replayJointData(
  data: string,
  scene: Record<string, unknown>,
  check: boolean,
  leanSha256?: string,
) {
  const { packet, report, source } = await jointPacket(data)
  if (leanSha256 && sha256(source) !== leanSha256) throw Error('Regenerated Lean SHA-256 mismatch')
  const actual = await captureJointData(scene, packet.tick, packet)
  if (actual !== data) {
    const replay = JSON.parse(actual)
    if (replay.sceneSha256 !== packet.sceneSha256) throw Error('Joint scene digest mismatch')
    const first = packet.samples.findIndex(
      (sample, i) =>
        JSON.stringify(sample) !== JSON.stringify(replay.samples[i]) ||
        JSON.stringify(packet.clock?.[i]) !== JSON.stringify(replay.clock?.[i]),
    )
    const at = packet.clock?.[first]
    const where =
      first < 0
        ? ''
        : ' at solve ' + first + (at ? ' (tick ' + at.tick + ', substep ' + at.substep + ')' : '')
    // A different motor target can explain many downstream impulse differences.
    for (const joint of packet.samples[first]?.joints ?? []) {
      const expected = joint.control?.target
      const actualTarget = replay.samples[first]?.joints.find(
        (candidate: { name: string }) => candidate.name === joint.name,
      )?.control?.target
      if (expected !== undefined && actualTarget !== undefined && expected !== actualTarget)
        throw Error(
          `Scene replay did not reproduce observations${where}. Motor ${joint.name} target was ${expected}, replay used ${actualTarget}.`,
        )
    }
    throw Error('Scene replay did not reproduce observations' + where)
  }
  return report(check, true)
}

export const verifyJointsShape = {
  ...packetReference,
  leanSha256: packetReference.sha256
    .describe('Expected SHA-256 of the regenerated Lean source, including the local specifications.')
    .optional(),
  check: z
    .boolean()
    .default(true)
    .describe(
      'Run Lean after exact scene replay. False checks replay only and leaves the equations unchecked.',
    ),
}
export async function verifyJoints(input: z.output<z.ZodObject<typeof verifyJointsShape>>) {
  const { dir, data } = await readWorkspacePacket(input)
  const file = join(dir, 'scene.json')
  if (!(await lstat(file)).isFile()) throw Error('Expected a workspace scene')
  const raw = await readFile(file, 'utf8')
  if (sha256(raw) !== JSON.parse(data).sceneSha256) throw Error('Joint scene digest mismatch')
  return {
    packetId: input.packetId,
    ...(await replayJointData(data, JSON.parse(raw), input.check, input.leanSha256)),
  }
}
