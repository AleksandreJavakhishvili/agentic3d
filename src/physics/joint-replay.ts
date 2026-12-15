import { readFile, lstat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { sha256 } from '../digest.js'
import { simulate } from '../physics.js'
import { evaluate } from '../scene.js'
import { createSession, runInputs } from '../game/session.js'
import { packetReference, readWorkspacePacket } from './certificate.js'
import { latestJointVersion, poseLimits } from './joint-certificate.js'
import { motionLimits } from './joint-motion.js'
import {
  driftVersion,
  exportJointPacket,
  jointRecording,
  jointPacket,
  timedVersion,
} from './joint-packet.js'

export async function captureJointData(
  scene: Record<string, unknown>,
  tick: number,
  packet?: Awaited<ReturnType<typeof jointPacket>>['packet'],
) {
  const frame = evaluate({ ...scene, physics: { ...(scene.physics as object), backend: 'native' } })
  const throughTick = packet?.throughTick ?? tick
  const recording = jointRecording(
    frame,
    { tick, throughTick, poseLimits: packet?.poseLimits, motionLimits: packet?.motionLimits },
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
    if (JSON.stringify(packet.startPoses) !== JSON.stringify(replay.startPoses))
      throw Error('Scene replay did not reproduce joint window start at tick ' + packet.tick)
    const first = packet.samples.findIndex(
      (sample, i) =>
        JSON.stringify(sample) !== JSON.stringify(replay.samples[i]) ||
        JSON.stringify(packet.clock?.[i]) !== JSON.stringify(replay.clock?.[i]) ||
        JSON.stringify(packet.drift?.[i]) !== JSON.stringify(replay.drift?.[i]),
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
async function savedJointData(input: z.output<z.ZodObject<typeof packetReference>>) {
  const { dir, data } = await readWorkspacePacket(input)
  const file = join(dir, 'scene.json')
  if (!(await lstat(file)).isFile()) throw Error('Expected a workspace scene')
  const raw = await readFile(file, 'utf8')
  if (sha256(raw) !== JSON.parse(data).sceneSha256) throw Error('Joint scene digest mismatch')
  return { data, raw }
}

export async function verifyJoints(input: z.output<z.ZodObject<typeof verifyJointsShape>>) {
  const { data, raw } = await savedJointData(input)
  return {
    packetId: input.packetId,
    ...(await replayJointData(data, JSON.parse(raw), input.check, input.leanSha256)),
  }
}

export const reviewJointsShape = {
  ...packetReference,
  poseLimits: poseLimits.optional(),
  motionLimits: motionLimits.optional(),
  check: z
    .boolean()
    .default(true)
    .describe('Run Lean on the candidate. False only exports the new packet.'),
}
export async function reviewJoints(input: z.output<z.ZodObject<typeof reviewJointsShape>>) {
  const { data, raw } = await savedJointData(input)
  const { packet } = await jointPacket(data)
  if (packet.version < 6)
    throw Error('Joint review requires a recording with solve timestamps (version 6 or later)')
  if (!input.poseLimits && !input.motionLimits) throw Error('Provide poseLimits or motionLimits')
  if (input.motionLimits && !packet.tickSeconds) throw Error('Joint motion requires a timed packet')
  // Preserve input key order for exact replay, including actions with optional fields.
  const {
    version,
    poseLimits: previous,
    motionLimits: priorMotion,
    ...observations
  } = JSON.parse(data) as typeof packet
  const limits = {
    poseLimits: input.poseLimits ?? previous,
    motionLimits: input.motionLimits ?? priorMotion,
  }
  const candidate = JSON.stringify({
    version: packet.drift
      ? driftVersion
      : packet.tickSeconds
        ? timedVersion(!!packet.startPoses, limits)
        : latestJointVersion,
    ...limits,
    ...observations,
  })
  const revision = Number(input.packetId.slice(1, input.packetId.indexOf('-')))
  if (!Number.isSafeInteger(revision)) throw Error('Invalid packet revision')
  const certificate = await exportJointPacket(revision, candidate, raw, input.check)
  const review = {
    parent: {
      packetId: input.packetId,
      sha256: input.sha256,
      version,
      ...(previous && { poseLimits: previous }),
      ...(priorMotion && { motionLimits: priorMotion }),
    },
    candidate: {
      packetId: certificate.packetId,
      sha256: certificate.sha256,
      version: certificate.version,
      ...(limits.poseLimits && { poseLimits: limits.poseLimits }),
      ...(limits.motionLimits && { motionLimits: limits.motionLimits }),
    },
  }
  const manifest = join(dirname(certificate.observations), 'review.json')
  await writeFile(manifest, JSON.stringify(review, null, 2) + '\n')
  return { review, manifest, certificate }
}
