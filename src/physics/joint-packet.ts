import { writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { sha256 } from '../digest.js'
import { exportDirectory } from '../workspace.js'
import type { Frame } from '../types.js'
import { inputSchema, type Recording } from '../game/inputs.js'
import { maxTicks, totalTicks } from '../recording.js'
import { checkContactSource } from './certificate.js'
import {
  jointSource,
  jointVersion,
  defaultJointVersion,
  latestJointVersion,
  poseLimits,
  type JointVersion,
} from './joint-certificate.js'
import type { JointSolve, JointSink } from './joint-audit.js'

const tick = z.int().positive().max(maxTicks)
export const jointRequest = z
  .strictObject({
    tick,
    poseLimits: poseLimits.optional(),
    throughTick: tick.optional(),
    check: z.boolean().optional(),
  })
  .describe('Capture native joint solves over inclusive ticks, optionally verify with Lean')
const stamp = z.strictObject({ tick, substep: z.int().min(1).max(8) })
const schema = z.strictObject({
  version: jointVersion,
  poseLimits: poseLimits.optional(),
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

export async function jointPacket(data: string) {
  checkSize(Buffer.byteLength(data))
  const packet = schema.parse(JSON.parse(data))
  validateClock(packet)
  const { samples, version, clock } = packet
  // jointSource validates every solve before we inspect or compile its fields.
  const source = await jointSource(samples, version, packet.poseLimits)
  const mounts = samples.flatMap((s) => s.joints)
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
      controlChecks,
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
      ...(failure ? { failedTick: failure.tick, failedSubstep: failure.substep } : {}),
    }
  }
  return { packet, source, report }
}

export function jointRecording(
  frame: Frame,
  request: z.infer<typeof jointRequest>,
  runs?: Recording['inputs'],
  version: JointVersion = request.poseLimits ? latestJointVersion : defaultJointVersion,
) {
  const { tick, throughTick = tick } = request
  if (throughTick < tick || throughTick - tick >= 512)
    throw Error('Select 1 to 512 consecutive joint ticks')
  const substeps = frame.scene.physics?.substeps ?? 1
  const samples: JointSolve[] = []
  const clock: z.infer<typeof stamp>[] = []
  let bytes = 0
  const observer = {
    atStep(index: number): JointSink | undefined {
      const current = Math.floor(index / substeps) + 1
      if (current < tick || current > throughTick) return
      return (sample) => {
        if (samples.length >= 512) throw Error('Expected at most 512 joint solves')
        for (const r of sample.joints) {
          if (version < 4) delete r.setup
          if (version < 3) delete r.mounts
          if (version === 1) delete r.control
        }
        bytes += Buffer.byteLength(JSON.stringify(sample))
        checkSize(bytes)
        clock.push({ tick: current, substep: (index % substeps) + 1 })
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
      tick,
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
