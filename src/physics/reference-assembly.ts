import { z } from 'zod'
import type { Scene } from '../types.js'
import type { JointReadings } from './joint-crossing.js'

export const attachments = z
  .literal('fixed')
  .optional()
  .describe(
    'Include every dynamic body rigidly connected to B through fixed joints. Report excluded joints and measured attachment errors.',
  )

type Physics = NonNullable<Scene['physics']>
type Peak = { joint: string; tick: number; value: number }

export function fixedAssembly(physics: Physics, root: string, drive: string) {
  const joints = Object.entries(physics.joints ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const neighbors = new Map<string, string[]>()
  for (const [, j] of joints) {
    if (j.type !== 'fixed') continue
    for (const [a, b] of [
      [j.a, j.b],
      [j.b, j.a],
    ]) {
      const list = neighbors.get(a) ?? []
      list.push(b)
      neighbors.set(a, list)
    }
  }
  // Set iteration visits appended members and counts each body once even in closed loops.
  const names = new Set([root])
  let massKg = 0
  for (const name of names) {
    const body = physics.bodies[name]
    if (body?.type !== 'dynamic') throw Error('Fixed attachment requires a dynamic body: ' + name)
    massKg += body.mass
    for (const other of neighbors.get(name) ?? []) names.add(other)
  }
  const links: string[] = [],
    excludedJoints: string[] = []
  for (const [id, j] of joints) {
    if (id === drive || (!names.has(j.a) && !names.has(j.b))) continue
    if (j.type === 'fixed') links.push(id)
    else excludedJoints.push(id)
  }
  let peakGapMm: Peak | null = null,
    peakRotationRad: Peak | null = null
  function observe(tick: number, readings: JointReadings) {
    for (const joint of links) {
      const reading = readings[joint]
      if (!reading?.active) throw Error('Inactive fixed attachment ' + joint + ' at tick ' + tick)
      const { gapMm, rotationErrorRad } = reading
      if (
        !Number.isFinite(gapMm) ||
        rotationErrorRad === undefined ||
        !Number.isFinite(rotationErrorRad)
      )
        throw Error('Invalid fixed attachment reading ' + joint + ' at tick ' + tick)
      if (!peakGapMm || gapMm > peakGapMm.value) peakGapMm = { joint, tick, value: gapMm }
      if (!peakRotationRad || rotationErrorRad > peakRotationRad.value)
        peakRotationRad = { joint, tick, value: rotationErrorRad }
    }
  }
  return {
    names,
    massKg,
    check(tick: number, before: JointReadings, after: JointReadings) {
      if (tick === 1) observe(0, before)
      observe(tick, after)
    },
    report() {
      return { bodies: [...names], massKg, links, excludedJoints, peakGapMm, peakRotationRad }
    },
  }
}
export type FixedAssembly = ReturnType<typeof fixedAssembly>
