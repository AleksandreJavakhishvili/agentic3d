import { z } from 'zod'
import type { BodyReading, ContactSample, ContactEnd } from './impact-audit.js'
import { literals } from './lean-values.js'
import { contactGroups } from './contact-groups.js'

export const vectorSchema = z.tuple([z.number(), z.number(), z.number()])
const reading = z.strictObject({
  velocity: vectorSchema,
  spin: vectorSchema,
  momentum: vectorSchema,
  angular: vectorSchema,
})
export const endpointSchema = z.strictObject({
  arm: vectorSchema,
  dynamic: z.boolean(),
  before: reading,
  after: reading,
})
type Sample = ContactSample & { ends?: [ContactEnd, ContactEnd] }
function vectors(r: BodyReading) {
  return [r.velocity, r.spin, r.momentum, r.angular]
}

// Keep occurrences in different solver subdivisions independent, even for
// the same named body. Fixed surfaces do not join independent groups.
export function balanceStatements(samples: Sample[]) {
  const seen = new Map<string, string>()
  const points = new Set<string>()
  const rows = samples.map((sample, index) => {
    const clock = [sample.substep, sample.subdivision].join('/')
    const point = JSON.stringify([clock, ...sample.pair.slice().sort(), sample.point])
    if (points.has(point)) throw Error('Duplicate contact observation')
    points.add(point)
    if (!sample.ends) throw Error('Missing balance endpoints')
    const ends = sample.ends.map((end, i) => {
      const key = clock + '/' + sample.pair[i]
      const signature = JSON.stringify([end.dynamic, end.before, end.after])
      if (seen.has(key) && seen.get(key) !== signature) throw Error('Inconsistent contact body state')
      seen.set(key, signature)
      if (!end.dynamic && JSON.stringify(end.before) !== JSON.stringify(end.after))
        throw Error('Support changed during impulse solve')
      return { key, end }
    })
    if (!ends.some((e) => e.end.dynamic)) throw Error('No dynamic body in contact')
    return { ends, sample, index }
  })
  const groups = contactGroups(rows, (row) => row.ends.filter((e) => e.end.dynamic).map((e) => e.key))
  const lines: string[] = []
  let bodies = 0
  for (const group of groups) {
    const values = group.flatMap(({ sample, ends }) => [
      ...sample.impulse,
      ...sample.before,
      ...sample.after,
      ...ends.flatMap(({ end }) => [
        ...end.arm,
        ...vectors(end.before).flat(),
        ...vectors(end.after).flat(),
      ]),
    ])
    const { scale, vector } = literals(values)
    const state = (r: BodyReading) => '⟨' + vectors(r).map(vector).join(', ') + '⟩'
    const accounts = new Map<string, { name: string; loads: string[] }>()
    const work: string[] = []
    for (const { ends, sample, index } of group) {
      const impulse = vector(sample.impulse)
      const names = ends.map(({ key, end }, side) => {
        let account = accounts.get(key)
        if (!account) {
          const name = 'state' + index + '_' + side
          lines.push(`def ${name} : Balance.Body := ⟨${state(end.before)}, ${state(end.after)}⟩`)
          account = { name, loads: [] }
          accounts.set(key, account)
        }
        const arm = vector(end.arm)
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
    for (const { name, loads } of accounts.values()) {
      if (!loads.length) continue
      bodies++
      moving.push(name)
      lines.push(
        `theorem body${name.slice(5)} : Balance.balanced ${scale} ${name} [${loads.join(', ')}] = true := by decide +kernel`,
      )
    }
    lines.push(
      `theorem energy${group[0].index} : Balance.passive ${scale} [${moving.join(', ')}] [${work.join(', ')}] = true := by decide +kernel`,
    )
  }
  return { lines, bodies, groups: groups.length }
}
