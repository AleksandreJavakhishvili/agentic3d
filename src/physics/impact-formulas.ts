import { z } from 'zod'
import type { ContactSample } from './impact-audit.js'
import type { ImpactReading } from './impact-laws.js'
import { literals } from './lean-values.js'

export const impactFormulas = z
  .array(
    z.strictObject({
      name: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,47}$/),
      expression: z
        .string()
        .min(1)
        .max(512)
        .describe(
          'Compare before, after (mm/s), impulse, mu or numbers. Rigid points support .n/.x/.y/.z, normal.xyz components, restitution, threshold and kg (impulse in kg mm/s). Fibers use .n/.u/.v and impulse per mass in mm/s. Use exact(0.1) for rational decimals, mm_s for one mm/s, + - * sq() abs() and one of == < <= > >=.',
        ),
    }),
  )
  .min(1)
  .max(8)
  .refine((xs) => new Set(xs.map((x) => x.name)).size === xs.length, 'Expected distinct formula names')

type Unit = { velocity: number; mass: number }
type Reading = {
  scale: bigint
  integer: (x: number) => bigint
  mu: bigint
  before: bigint[]
  after: bigint[]
  impulse: bigint[]
  normal: bigint[]
  threshold: bigint
  restitution: bigint
}
type Value = (r: Reading) => bigint
type Term = { value: Value; code: string; degree: number; places: number; unit: Unit | null }
const scalar = { velocity: 0, mass: 0 }
const speed = { velocity: 1, mass: 0 }
const mass = { velocity: 0, mass: 1 }
const momentum = { velocity: 1, mass: 1 }

function impactFields(rigid: boolean) {
  const fields = new Map<string, Term>()
  function add(name: string, code: string, unit: Unit, value: Value, degree = 1) {
    fields.set(name, { code, value, unit, degree, places: 0 })
  }
  add('mu', 'measured.mu', scalar, (r) => r.mu)
  add('mm_s', 'measured.s', speed, (r) => r.scale)
  const axes = ['x', 'y', 'z']
  if (rigid) {
    add('kg', 'measured.s', mass, (r) => r.scale)
    add('restitution', 'measured.restitution', scalar, (r) => r.restitution)
    add('threshold', 'measured.threshold', speed, (r) => r.threshold)
    axes.forEach((axis, i) =>
      add('normal.' + axis, 'measured.normal.' + axis, scalar, (r) => r.normal[i]),
    )
  }
  for (const [label, field] of [
    ['before', 'initial'],
    ['after', 'final'],
    ['impulse', 'push'],
  ] as const) {
    const unit = rigid && label === 'impulse' ? momentum : speed
    const vector = 'measured.' + field
    const names = rigid ? axes : ['n', 'u', 'v']
    names.forEach((name, i) => add(label + '.' + name, vector + '.' + axes[i], unit, (r) => r[label][i]))
    if (rigid)
      add(
        label + '.n',
        '(Contact.dot ' + vector + ' measured.normal)',
        unit,
        (r) => r[label].reduce((sum, x, i) => sum + x * r.normal[i], 0n),
        2,
      )
  }
  return fields
}
const relations = new Map<string, [string, (a: bigint, b: bigint) => boolean]>([
  ['==', ['=', (a, b) => a === b]],
  ['<=', ['≤', (a, b) => a <= b]],
  ['>=', ['≥', (a, b) => a >= b]],
  ['<', ['<', (a, b) => a < b]],
  ['>', ['>', (a, b) => a > b]],
])

// Each numerator has denominator measured.s ^ degree times 10 ^ places. Track physical
// dimensions separately because even dimensionless readings are scaled.
function align(a: Term, b: Term) {
  if (a.unit && b.unit && (a.unit.velocity !== b.unit.velocity || a.unit.mass !== b.unit.mass)) {
    const describe = (u: Unit) => 'kg^' + u.mass + ' (mm/s)^' + u.velocity
    throw Error('Incompatible units ' + describe(a.unit) + ' and ' + describe(b.unit))
  }
  const degree = Math.max(a.degree, b.degree)
  const places = Math.max(a.places, b.places)
  function scaled(x: Term) {
    const binary =
      x.degree === degree ? x.code : '(' + x.code + ' * measured.s ^ ' + (degree - x.degree) + ')'
    const code =
      x.places === places ? binary : '(' + binary + ' * (10 : Int) ^ ' + (places - x.places) + ')'
    const value = (r: Reading) =>
      x.value(r) * r.scale ** BigInt(degree - x.degree) * 10n ** BigInt(places - x.places)
    return { code, value }
  }
  return { left: scaled(a), right: scaled(b), degree, places, unit: a.unit ?? b.unit }
}
function product(a: Term, b: Term, code: string): Term {
  const degree = a.degree + b.degree
  if (degree > 8) throw Error('Formula degree exceeds 8')
  const unit =
    a.unit && b.unit
      ? { mass: a.unit.mass + b.unit.mass, velocity: a.unit.velocity + b.unit.velocity }
      : null
  return { degree, unit, code, value: (r) => a.value(r) * b.value(r), places: a.places + b.places }
}

function compile(fields: Map<string, Term>, expression: string, literal: (x: number) => string) {
  const tokens = expression.match(/[a-zA-Z_][a-zA-Z_0-9.]*|\d+(?:\.\d+)?|<=|>=|==|\S/g) ?? []
  if (tokens.length > 96) throw Error('Formula exceeds 96 tokens')
  let i = 0,
    observed = false
  function atom(): Term {
    const token = tokens[i++]
    if (token === '-') {
      const x = atom()
      return { ...x, value: (r) => -x.value(r), code: '(-' + x.code + ')' }
    }
    if (token === '(' || token === 'sq' || token === 'abs') {
      if (token !== '(' && tokens[i++] !== '(') throw Error('Expected (')
      const x = sum()
      if (tokens[i++] !== ')') throw Error('Expected )')
      if (token === 'sq') return product(x, x, '(' + x.code + ' ^ 2)')
      if (token === 'abs')
        return { ...x, value: (r) => abs(x.value(r)), code: '(Int.ofNat (Int.natAbs ' + x.code + '))' }
      return x
    }
    if (token === 'exact' || (token && /^\d/.test(token))) {
      const exact = token === 'exact'
      if (exact && tokens[i++] !== '(') throw Error('Expected exact(decimal)')
      const digits = exact ? tokens[i++] : token
      if (exact && (!digits || !/^\d/.test(digits) || tokens[i++] !== ')'))
        throw Error('Expected exact(decimal)')
      if (digits.length > 24) throw Error('Numeric literal exceeds 24 characters')
      if (exact) {
        const numerator = BigInt(digits.replace('.', ''))
        const places = digits.split('.')[1]?.length ?? 0
        return {
          degree: 1,
          places,
          value: (r) => numerator * r.scale,
          unit: numerator === 0n ? null : scalar,
          code: '(' + numerator + ' * measured.s)',
        }
      }
      const n = Number(digits)
      return {
        degree: 1,
        places: 0,
        value: (r) => r.integer(n),
        unit: n === 0 ? null : scalar,
        code: '(' + literal(n) + ' : Int)',
      }
    }
    const term = fields.get(token)
    if (!term) throw Error('Expected a number or impact field, got ' + (token ?? 'end'))
    observed ||= token !== 'mm_s' && token !== 'kg'
    return term
  }
  function multiply() {
    let a = atom()
    while (tokens[i] === '*') {
      i++
      const b = atom()
      a = product(a, b, '(' + a.code + ' * ' + b.code + ')')
    }
    return a
  }
  function sum() {
    let a = multiply()
    while (tokens[i] === '+' || tokens[i] === '-') {
      const op = tokens[i++]
      const { left, right, degree, places, unit } = align(a, multiply())
      a = {
        degree,
        places,
        unit,
        code: '(' + left.code + ' ' + op + ' ' + right.code + ')',
        value: (r) => (op === '+' ? left.value(r) + right.value(r) : left.value(r) - right.value(r)),
      }
    }
    return a
  }
  const a = sum()
  const operator = tokens[i++]
  const relation = relations.get(operator)
  if (!relation) throw Error('Expected a comparison')
  const [op, pass] = relation
  const { left, right, unit, degree, places } = align(a, sum())
  if (i !== tokens.length) throw Error('Unexpected token ' + tokens[i])
  if (!observed) throw Error('Expected an observed impact field')
  return {
    predicate: left.code + ' ' + op + ' ' + right.code,
    compare(r: Reading) {
      const a = left.value(r),
        b = right.value(r)
      return pass(a, b) ? undefined : { a, b, operator, degree, places }
    },
    velocityPower: unit?.velocity ?? null,
    massPower: unit?.mass ?? null,
  }
}

// Bind literals only after the common binary scale is known. The parser
// generates every placeholder, including its index.
export function compileFormulas(formulas: z.output<typeof impactFormulas> = [], rigid = false) {
  const fields = impactFields(rigid)
  const constants: number[] = []
  const checks = formulas.map(({ name, expression }, index) => {
    try {
      const { predicate, velocityPower, massPower, compare } = compile(
        fields,
        expression,
        (x) => '@' + (constants.push(x) - 1) + '@',
      )
      return {
        name,
        compare,
        velocityPower,
        ...(rigid ? { massPower } : {}),
        statement: (literal: (x: number) => string, sample?: number) => {
          const claim = predicate.replace(/@(\d+)@/g, (_, i) => literal(constants[Number(i)]))
          const label = sample === undefined ? `formula${index}` : `rigidFormula${sample}_${index}`
          return `theorem ${label} : ${claim} := by decide +kernel`
        },
      }
    } catch (error) {
      throw Error('Formula ' + name + ': ' + (error as Error).message)
    }
  })
  function diagnose(samples: ContactSample[], impact?: ImpactReading) {
    if (!checks.length) return []
    const points = impact
      ? [
          {
            before: impact.beforeMmS,
            after: impact.afterMmS,
            impulse: impact.impulsePerMassMmS,
            mu: impact.coefficient,
            normal: [],
            restitution: 0,
            threshold: 0,
          },
        ]
      : samples
    // All points share one denominator so ranking residuals is exact.
    const { shift, integer } = literals([
      ...constants,
      ...points.flatMap((p) => [
        p.mu,
        p.restitution,
        p.threshold,
        ...p.before,
        ...p.after,
        ...p.impulse,
        ...p.normal,
      ]),
    ])
    const readings = points.map((p) => ({
      scale: 1n << BigInt(shift),
      integer,
      mu: integer(p.mu),
      threshold: integer(p.threshold),
      restitution: integer(p.restitution),
      normal: p.normal.map(integer),
      before: p.before.map(integer),
      after: p.after.map(integer),
      impulse: p.impulse.map(integer),
    }))
    return checks.flatMap(({ name, compare }) => {
      let count = 0,
        sample = 0,
        worst: ReturnType<typeof compare>
      for (const [i, r] of readings.entries()) {
        const miss = compare(r)
        if (!miss) continue
        count++
        if (!worst || abs(miss.a - miss.b) > abs(worst.a - worst.b)) {
          worst = miss
          sample = i
        }
      }
      if (!worst) return []
      const { a, b, operator, degree, places } = worst
      const format = decimal(shift * degree, places)
      return [
        { name, count, sample, operator, left: format(a), right: format(b), difference: format(a - b) },
      ]
    })
  }
  return {
    checks,
    constants,
    diagnose,
    formulaChecks: checks.map(({ statement, compare, ...metadata }) => metadata),
  }
}

function abs(n: bigint) {
  return n < 0n ? -n : n
}

// n / (2^bits * 10^places) has a terminating decimal expansion.
function decimal(bits: number, places: number) {
  const factor = 5n ** BigInt(bits)
  const digits = bits + places
  return (n: bigint) => {
    if (!n) return '0'
    const raw = String(abs(n) * factor).padStart(digits + 1, '0')
    const fraction = raw.slice(-digits).replace(/0+$/, '')
    return (n < 0n ? '-' : '') + raw.slice(0, -digits) + (fraction ? '.' + fraction : '')
  }
}
