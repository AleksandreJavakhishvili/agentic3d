import { Vector3 } from 'three'
import { rotationAxis } from './rotation-axis.js'
import { id } from '../id.js'
import {
  assemblyValues,
  assemblyDefinition,
  matchingRoot,
  type Assembly,
} from './assembly-certificate.js'
import { z } from 'zod'
import type { BodyReading, ContactSample, ContactEnd } from './impact-audit.js'
import { literals, vectorSchema, solidShapes, orientationSchema } from './lean-values.js'
import { contactGroups } from './contact-groups.js'

const reading = z.strictObject({
  velocity: vectorSchema,
  spin: vectorSchema,
  momentum: vectorSchema,
  angular: vectorSchema,
})
export const endpointSchema = z.strictObject({
  rotationAxis: rotationAxis.optional(),
  reactionKgMm2S: vectorSchema.optional(),
  owner: id.optional(),
  memberArm: vectorSchema.optional(),
  inertia: z
    .strictObject({
      mass: z.number().positive(),
      shape: z.enum(solidShapes),
      dimensions: vectorSchema,
      orientation: orientationSchema,
    })
    .optional(),
  arm: vectorSchema,
  dynamic: z.boolean(),
  before: reading,
  after: reading,
})
type Sample = ContactSample & { ends?: [ContactEnd, ContactEnd] }
function accountKey(sample: ContactSample, side: number, end: ContactEnd) {
  return [sample.substep, sample.subdivision, end.owner ?? sample.pair[side]].join('/')
}

// Infer one world reaction from the complete subdivision. Lean independently
// reconstructs every signed moment from the packet using exact integers.
export function captureReactions(samples: Sample[]) {
  const accounts = new Map<string, { reaction: Vector3; ends: ContactEnd[] }>()
  for (const sample of samples)
    sample.ends?.forEach((end, side) => {
      if (!end.rotationAxis) return
      const key = accountKey(sample, side, end)
      let account = accounts.get(key)
      if (!account) {
        account = {
          reaction: new Vector3(...end.after.angular).sub(new Vector3(...end.before.angular)),
          ends: [],
        }
        accounts.set(key, account)
      }
      account.ends.push(end)
      const torque = new Vector3(...end.arm).cross(new Vector3(...sample.impulse))
      account.reaction.addScaledVector(torque, side ? 1 : -1)
    })
  for (const { reaction, ends } of accounts.values()) {
    const axis = ends[0].rotationAxis!
    if (axis !== 'locked') reaction[axis] = 0
    for (const end of ends) end.reactionKgMm2S = reaction.toArray()
  }
}
function vectors(r: BodyReading) {
  return [r.velocity, r.spin, r.momentum, r.angular]
}

// Keep occurrences in different solver subdivisions independent, even for
// the same named body. Fixed surfaces do not join independent groups.
export function balanceStatements(
  samples: Sample[],
  inertia: boolean,
  assemblies?: Record<string, Assembly>,
) {
  const owners = new Map<string, string>()
  const used = new Set<string>()
  for (const [owner, a] of Object.entries(assemblies ?? {})) {
    for (const p of a.parts) {
      if (owners.has(p.name)) throw Error('Repeated compound member')
      owners.set(p.name, owner)
    }
  }
  const axes = new Map<string, ContactEnd['rotationAxis']>()
  const observed = new Map<string, string>()
  const properties = new Map<string, string>()
  const seen = new Map<string, string>()
  const rows = samples.map((sample, index) => {
    if (!sample.ends) throw Error('Missing balance endpoints')
    const ends = sample.ends.map((end, i) => {
      const part = sample.pair[i]
      const body = end.owner ?? part
      if (end.owner && !end.dynamic) throw Error('Expected a dynamic compound endpoint')
      if (observed.has(part) && observed.get(part) !== body)
        throw Error('Inconsistent compound ownership')
      observed.set(part, body)
      const assembly = end.owner ? assemblies?.[body] : undefined
      if (inertia && (owners.get(part) !== end.owner || (end.owner && !assembly)))
        throw Error('Invalid compound endpoint')
      if (!!end.memberArm !== !!assembly) throw Error('Missing or unexpected compound arm')
      if (assembly) {
        if (!end.inertia || !matchingRoot(assembly, body, end.inertia.shape, end.inertia.dimensions))
          throw Error('Invalid compound root')
        used.add(body)
      }
      if (!!end.inertia !== (inertia && end.dynamic))
        throw Error('Missing or unexpected contact inertia')
      if (inertia) {
        const spec = JSON.stringify([
          end.dynamic,
          end.inertia?.shape,
          end.inertia?.mass,
          end.inertia?.dimensions,
        ])
        if (properties.has(body) && properties.get(body) !== spec)
          throw Error('Inconsistent collider properties')
        properties.set(body, spec)
      }
      if (!!end.rotationAxis !== !!end.reactionKgMm2S || (end.rotationAxis && !end.dynamic))
        throw Error('Missing or unexpected rotation reaction')
      if (axes.has(body) && axes.get(body) !== end.rotationAxis)
        throw Error('Inconsistent rotation axis')
      axes.set(body, end.rotationAxis)
      const key = accountKey(sample, i, end)
      const signature = JSON.stringify([
        end.dynamic,
        end.before,
        end.after,
        end.inertia,
        end.reactionKgMm2S,
      ])
      if (seen.has(key) && seen.get(key) !== signature) throw Error('Inconsistent contact body state')
      seen.set(key, signature)
      if (!end.dynamic && JSON.stringify(end.before) !== JSON.stringify(end.after))
        throw Error('Support changed during impulse solve')
      return { key, end, assembly }
    })
    if (ends[0].key === ends[1].key) throw Error('Self contact inside a compound')
    if (!ends.some((e) => e.end.dynamic)) throw Error('No dynamic body in contact')
    return { ends, sample, index }
  })
  if (used.size !== Object.keys(assemblies ?? {}).length) throw Error('Unused compound properties')
  for (const owner of observed.values())
    if (observed.has(owner) && observed.get(owner) !== owner)
      throw Error('Invalid nested compound owner')
  const groups = contactGroups(rows, (row) => row.ends.filter((e) => e.end.dynamic).map((e) => e.key))
  const lines: string[] = []
  let reactions = 0,
    bodies = 0,
    arms = 0
  for (const group of groups) {
    const values = group.flatMap(({ sample, ends }) => [
      ...sample.impulse,
      ...sample.before,
      ...sample.after,
      ...ends.flatMap(({ end }) => [
        ...end.arm,
        ...(end.reactionKgMm2S ?? []),
        ...(end.memberArm ?? []),
        ...(end.inertia
          ? [end.inertia.mass, ...end.inertia.dimensions, ...end.inertia.orientation]
          : []),
        ...vectors(end.before).flat(),
        ...vectors(end.after).flat(),
      ]),
    ])
    const shapes = new Map(
      group.flatMap((row) =>
        row.ends.filter((e) => e.assembly).map((e) => [e.key, e.assembly!] as const),
      ),
    )
    for (const a of shapes.values()) values.push(...assemblyValues(a))
    const enc = literals(values)
    const { scale, vector, literal } = enc
    const state = (r: BodyReading) => '⟨' + vectors(r).map(vector).join(', ') + '⟩'
    const accounts = new Map<string, { name: string; loads: string[]; end: ContactEnd }>()
    const work: string[] = []
    for (const { ends, sample, index } of group) {
      const impulse = vector(sample.impulse)
      const names = ends.map(({ key, end }, side) => {
        let account = accounts.get(key)
        if (!account) {
          const name = 'state' + index + '_' + side
          lines.push(`def ${name} : Balance.Body := ⟨${state(end.before)}, ${state(end.after)}⟩`)
          if (end.inertia) {
            const { mass, shape, dimensions, orientation } = end.inertia
            const args = [
              scale,
              literal(mass),
              solidShapes.indexOf(shape),
              vector(dimensions),
              vector(orientation.slice(0, 3)),
              literal(orientation[3]),
              name,
            ]
            const assembly = shapes.get(key)
            if (assembly) {
              const ref = name + 'Assembly'
              lines.push(assemblyDefinition(ref, assembly, enc))
              args.push(ref)
            }
            lines.push(
              `theorem inertia${index}_${side} : ${assembly ? 'CompoundImpact' : 'Inertia'}.accepts ${args.join(' ')} = true := by decide +kernel`,
            )
          }
          account = { name, loads: [], end }
          accounts.set(key, account)
        }
        const arm = vector(end.arm)
        if (end.memberArm) {
          const ref = account.name + 'Assembly'
          const part = shapes.get(key)!.parts.findIndex((p) => p.name === sample.pair[side])
          const q = end.inertia!.orientation
          const args = [
            scale,
            ref,
            part,
            vector(q.slice(0, 3)),
            literal(q[3]),
            vector(end.memberArm),
            arm,
          ]
          lines.push(
            `theorem arm${index}_${side} : CompoundImpact.arm ${args.join(' ')} = true := by decide +kernel`,
          )
          arms++
        }
        const opposite = `(Balance.mul (-1) ${impulse})`
        if (end.dynamic) account.loads.push(`⟨${arm}, ${side ? opposite : impulse}⟩`)
        else
          work.push(
            `Contact.dot (Balance.atPoint ${scale} ${account.name}.initial ${arm}) ${side ? impulse : opposite}`,
          )
        return account.name
      })
      lines.push(
        `theorem relative${index} : Balance.relative ${scale} ${names.join(' ')} ${ends.map((e) => vector(e.end.arm)).join(' ')} ${vector(sample.before)} ${vector(sample.after)} = true := by decide +kernel`,
      )
    }
    const moving = []
    for (const { name, loads, end } of accounts.values()) {
      if (!loads.length) continue
      bodies++
      moving.push(name)
      const constrained = end.rotationAxis && end.reactionKgMm2S
      const predicate = constrained
        ? `RotationReaction.accepts ${scale} .${end.rotationAxis} ${vector(constrained)}`
        : `Balance.balanced ${scale}`
      if (constrained) reactions++
      lines.push(
        `theorem ${constrained ? 'reaction' : 'body'}${name.slice(5)} : ${predicate} ${name} [${loads.join(', ')}] = true := by decide +kernel`,
      )
    }
    lines.push(
      `theorem energy${group[0].index} : Balance.passive ${scale} [${moving.join(', ')}] [${work.join(', ')}] = true := by decide +kernel`,
    )
  }
  return { lines, bodies, arms, reactions, groups: groups.length }
}
