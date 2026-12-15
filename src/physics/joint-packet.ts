import { writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { sha256 } from '../digest.js'
import { exportDirectory } from '../workspace.js'
import type { Frame } from '../types.js'
import { inputSchema, type Recording } from '../game/inputs.js'
import { maxTicks, totalTicks } from '../recording.js'
import { motionLimits, motionSource, type CorrectionPeak } from './joint-motion.js'
import { id } from '../id.js'
import { literals, orientationSchema, vectorSchema } from './lean-values.js'
import { checkContactSource, specification } from './certificate.js'
import {
  jointSource,
  jointVersion,
  defaultJointVersion,
  latestJointVersion,
  poseLimits,
} from './joint-certificate.js'
import type { JointSolve, JointSink, JointStart, JointDrift } from './joint-audit.js'

const tick = z.int().positive().max(maxTicks)
export const jointRequest = z
  .strictObject({
    tick,
    poseLimits: poseLimits.optional(),
    motionLimits: motionLimits.optional(),
    throughTick: tick.optional(),
    check: z.boolean().optional(),
  })
  .describe('Capture native joint solves over inclusive ticks, optionally verify with Lean')
// Timed packets keep the standalone equation source compatible with prior SDK versions.
const timed = 11
export const timedPose = 12
export const timedMotion = 13
const windowVersion = 14
export const driftVersion = 15
export function timedVersion(
  hasStart: boolean,
  limits: Pick<z.infer<typeof jointRequest>, 'motionLimits' | 'poseLimits'>,
) {
  if (hasStart) return windowVersion
  if (limits.motionLimits) return timedMotion
  return limits.poseLimits ? timedPose : timed
}
const packetVersion = z.union([
  jointVersion,
  z.literal(timed),
  z.literal(timedPose),
  z.literal(timedMotion),
  z.literal(windowVersion),
  z.literal(driftVersion),
])
const division = z.int().min(1).max(512)
const stamp = z.strictObject({
  tick,
  substep: z.int().min(1).max(8),
  subdivision: division.optional(),
  end: z.number().positive().max(512).optional(),
  divisions: division.optional(),
})
const schema = z.strictObject({
  version: packetVersion,
  drift: z
    .array(
      z
        .array(
          z.strictObject({ velocity: vectorSchema, acceleration: vectorSchema, spin: vectorSchema }),
        )
        .max(1024),
    )
    .max(512)
    .optional(),
  startPoses: z
    .array(z.strictObject({ name: id, center: vectorSchema, orientation: orientationSchema }))
    .min(1)
    .max(1024)
    .optional(),
  tickSeconds: z.number().positive().optional(),
  poseLimits: poseLimits.optional(),
  motionLimits: motionLimits.optional(),
  tick,
  backend: z.literal('native'),
  sceneSha256: z.string().regex(/^[a-f0-9]{64}$/),
  throughTick: tick.optional(),
  substeps: z.int().min(1).max(8).optional(),
  inputs: inputSchema.optional(),
  clock: z.array(stamp).max(512).optional(),
  samples: z.array(z.custom<JointSolve>()).min(1).max(512),
})
function checkSize(bytes: number) {
  if (bytes > 1024 * 1024) throw Error('Joint evidence exceeds 1 MiB')
}
function validateClock(p: z.infer<typeof schema>) {
  const { version, tick, throughTick, inputs, clock, substeps, samples } = p
  if (
    version < timed &&
    (p.tickSeconds !== undefined ||
      clock?.some(
        (s) => s.subdivision !== undefined || s.end !== undefined || s.divisions !== undefined,
      ))
  )
    throw Error('Unexpected legacy joint timing')
  if (version < 6) {
    if (tick > 10000 || throughTick || inputs || clock || substeps)
      throw Error('Invalid legacy joint packet')
    return
  }
  if (
    !throughTick ||
    !clock ||
    !substeps ||
    clock.length !== samples.length ||
    (inputs ? totalTicks(inputs) !== throughTick : throughTick > 12000)
  )
    throw Error('Invalid joint recording')
  // A configured substep can contain several velocity solves due to CCD.
  let last = -1
  for (const s of clock) {
    const index = (s.tick - tick) * substeps + s.substep - 1
    if (s.substep > substeps || index < 0 || index < last || index > last + 1)
      throw Error('Invalid or missing joint solve timing')
    last = index
  }
  if (last + 1 !== (throughTick - tick + 1) * substeps) throw Error('Incomplete joint recording')
}

async function intervalSource(p: z.infer<typeof schema>) {
  if (p.version < timed) return ''
  const { clock, substeps, tickSeconds } = p
  if (!clock || !substeps || !tickSeconds) throw Error('Missing joint interval timing')
  const lines = [await specification('JointClock')]
  let start = 0,
    ordinal = 0,
    count = 0
  for (const [i, stamp] of clock.entries()) {
    const { subdivision, end, divisions } = stamp
    if (
      !divisions ||
      !end ||
      subdivision !== ordinal + 1 ||
      (ordinal && divisions !== count) ||
      end <= start ||
      end > Math.floor(start) + 1
    )
      throw Error('Invalid joint subdivision timing at solve ' + i)
    const next = clock[i + 1]
    const last = !next || next.tick !== stamp.tick || next.substep !== stamp.substep
    if (last !== (end === divisions)) throw Error('Incomplete joint subdivision timing at solve ' + i)
    const h = p.samples[i].seconds
    if (h !== (tickSeconds / substeps / divisions) * (end - start))
      throw Error('Joint duration mismatch at solve ' + i)
    const { literal: n, scale } = literals([tickSeconds, start, end, h])
    lines.push(
      `theorem jointClock${i} : Joint.interval ${scale} ${n(tickSeconds)} ${substeps} ${divisions} ${n(start)} ${n(end)} ${n(h)} = true := by decide +kernel`,
    )
    start = last ? 0 : end
    ordinal = last ? 0 : subdivision
    count = divisions
  }
  return '\n' + lines.join('\n')
}

export async function jointPacket(data: string) {
  checkSize(Buffer.byteLength(data))
  const packet = schema.parse(JSON.parse(data))
  validateClock(packet)
  const { samples, version, clock } = packet
  // jointSource validates every solve before we inspect or compile its fields.
  if ((version === driftVersion) !== !!packet.drift) throw Error('Invalid joint drift evidence version')
  const needsStart = version === windowVersion || (version === driftVersion && packet.tick > 1)
  if (needsStart !== !!packet.startPoses || (packet.startPoses && packet.tick === 1))
    throw Error('Invalid joint window start')
  if (version < windowVersion && (version === timedMotion) !== !!packet.motionLimits)
    throw Error('Joint motion limits require packet version 13 or later')
  const equations =
    version < timed
      ? jointVersion.parse(version)
      : version === timedPose || (version >= timedMotion && packet.poseLimits)
        ? latestJointVersion
        : defaultJointVersion
  const base =
    (await jointSource(samples, equations, packet.poseLimits)) + (await intervalSource(packet))
  if (packet.startPoses) {
    const expected = new Set(samples[0].joints.flatMap((j) => [j.a, j.b]))
    if (
      packet.startPoses.length !== expected.size ||
      packet.startPoses.some((b) => !expected.delete(b.name))
    )
      throw Error('Joint window start must cover each endpoint once')
  }
  if (
    packet.drift &&
    (packet.drift.length !== samples.length ||
      packet.drift.some((rows, i) => rows.length !== samples[i].bodies.length))
  )
    throw Error('Incomplete joint drift evidence')
  const motion =
    packet.motionLimits &&
    (await motionSource(samples, packet.tick, packet.motionLimits, packet.startPoses, packet.drift))
  const source = base + (motion?.source ?? '')
  const driftCount = packet.drift?.reduce((sum, rows) => sum + rows.length, 0)
  const mounts = samples.flatMap((s) => s.joints)
  function locate(peak: CorrectionPeak | undefined) {
    if (!peak) return
    const at = clock![peak.solve]
    return { ...peak, tick: at.tick, substep: at.substep, subdivision: at.subdivision }
  }
  const controlChecks = mounts.filter((j) => j.control).length
  async function report(check: boolean, sceneReplayed = false) {
    const result = check ? await checkContactSource(source) : { status: 'unchecked' as const }
    const failure =
      'failedSample' in result && result.failedSample !== undefined
        ? clock?.[result.failedSample]
        : undefined
    return {
      tick: packet.tick,
      throughTick: packet.throughTick,
      backend: packet.backend,
      version,
      solves: samples.length,
      ...(packet.tickSeconds && { tickSeconds: packet.tickSeconds, intervalChecks: samples.length }),
      controlChecks,
      ...(motion && {
        motionChecks: motion.checks,
        ...(packet.drift && {
          driftChecks: driftCount,
          peakCorrectionMm: locate(motion.peakCorrectionMm),
          peakCorrectionRad: locate(motion.peakCorrectionRad),
        }),
        ...(packet.motionLimits?.correction && { correctionChecks: driftCount }),
        motionLimits: packet.motionLimits,
        firstMotionSolve: motion.first,
      }),
      ...(motion &&
        'failedEndpoint' in result &&
        result.failedEndpoint !== undefined &&
        (result.failedCheck === 'jointPositionCorrection' ||
          result.failedCheck === 'jointRotationCorrection' ||
          result.failedCheck === 'jointStart' ||
          result.failedCheck === 'jointDisplacement' ||
          result.failedCheck === 'jointTurn') && {
          failedBody: motion.names[result.failedEndpoint],
        }),
      ...('failedEndpoint' in result &&
        result.failedEndpoint !== undefined &&
        (result.failedCheck === 'jointSpeed' || result.failedCheck === 'jointSpin') && {
          failedBody: samples[result.failedSample].bodies[result.failedEndpoint].name,
        }),
      ...(packet.poseLimits && { poseLimits: packet.poseLimits, poseChecks: mounts.length }),
      ...('failedEndpoint' in result &&
        result.failedEndpoint !== undefined &&
        (result.failedCheck === 'jointLinear' || result.failedCheck === 'jointAngular') && {
          failedJoint: samples[result.failedSample].joints[result.failedEndpoint].name,
        }),
      ...(version >= 3 ? { geometryChecks: mounts.length } : {}),
      ...(version >= 4 ? { setupChecks: mounts.length } : {}),
      ...(version >= 5
        ? { reactionChecks: samples.flatMap((s) => s.bodies).filter((b) => b.rotationAxis).length }
        : {}),
      inertiaChecks: controlChecks,
      sceneReplayed,
      sha256: sha256(data),
      leanSha256: sha256(source),
      ...result,
      ...(failure?.subdivision && { failedSubdivision: failure.subdivision }),
      ...(failure ? { failedTick: failure.tick, failedSubstep: failure.substep } : {}),
    }
  }
  return { packet, source, report }
}

export function jointRecording(
  frame: Frame,
  request: z.infer<typeof jointRequest>,
  runs?: Recording['inputs'],
  version: z.infer<typeof packetVersion> = driftVersion,
) {
  const { tick, throughTick = tick } = request
  if (throughTick < tick || throughTick - tick >= 512)
    throw Error('Select 1 to 512 consecutive joint ticks')
  const substeps = frame.scene.physics?.substeps ?? 1
  const samples: JointSolve[] = []
  const clock: z.infer<typeof stamp>[] = []
  let bytes = 0
  let startPoses: JointStart[] | undefined
  const drift: JointDrift[][] | undefined = version === driftVersion ? [] : undefined
  const pending = new Map<string, JointDrift>()
  const observer = {
    driftAt: drift
      ? (index: number) => {
          if (index < (tick - 1) * substeps || index >= throughTick * substeps) return
          pending.clear()
          return pending
        }
      : undefined,
    start:
      version >= windowVersion && tick > 1
        ? {
            index: (tick - 1) * substeps,
            record(poses: JointStart[]) {
              startPoses = poses
            },
          }
        : undefined,
    atStep(index: number, subdivision: number, end: number, divisions: number): JointSink | undefined {
      const current = Math.floor(index / substeps) + 1
      if (current < tick || current > throughTick) return
      return (sample) => {
        if (samples.length >= 512) throw Error('Expected at most 512 joint solves')
        for (const r of sample.joints) {
          if (version < 4) delete r.setup
          if (version < 3) delete r.mounts
          if (version === 1) delete r.control
        }
        if (drift) {
          const rows = sample.bodies.map((b) => {
            const row = pending.get(b.name)
            if (!row) throw Error('Missing drift for ' + b.name)
            return row
          })
          bytes += Buffer.byteLength(JSON.stringify(rows))
          drift.push(rows)
        }
        bytes += Buffer.byteLength(JSON.stringify(sample))
        checkSize(bytes)
        clock.push({
          tick: current,
          substep: (index % substeps) + 1,
          ...(version >= timed && { subdivision, end, divisions }),
        })
        samples.push(sample)
      }
    },
  }
  const scene = JSON.stringify(frame.scene)
  function data(end: number) {
    if (end < throughTick) throw Error('Session ended before requested joint certificate range')
    if (!samples.length) throw Error('No active joint solves in selected range')
    const inputs = runs ? ([] as Recording['inputs']) : undefined
    let left = throughTick
    if (runs && inputs)
      for (const run of runs) {
        if (!left) break
        const ticks = Math.min(left, run.ticks)
        inputs.push({ ...run, ticks })
        left -= ticks
      }
    return JSON.stringify({
      version,
      poseLimits: request.poseLimits,
      motionLimits: request.motionLimits,
      startPoses,
      drift,
      tick,
      ...(version >= timed && { tickSeconds: frame.scene.physics!.dt }),
      backend: 'native',
      sceneSha256: sha256(scene),
      ...(version >= 6 ? { throughTick, substeps, inputs, clock } : {}),
      samples,
    })
  }
  async function write(revision: number, end: number) {
    const raw = data(end)
    return exportJointPacket(revision, raw, scene, !!request.check)
  }
  return { observer, data, write }
}

export async function exportJointPacket(revision: number, raw: string, scene: string, check: boolean) {
  const proof = await jointPacket(raw)
  const dir = await exportDirectory(revision)
  const observations = join(dir, 'observations.json'),
    lean = join(dir, 'Observed.lean'),
    scenePath = join(dir, 'scene.json')
  await Promise.all([
    writeFile(observations, raw),
    writeFile(lean, proof.source),
    writeFile(scenePath, scene),
  ])
  return {
    packetId: basename(dir),
    observations,
    lean,
    scene: scenePath,
    ...(await proof.report(check)),
  }
}
