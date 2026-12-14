import { z } from 'zod'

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
type Term = { code: string; degree: number; places: number; unit: Unit | null }
const scalar = { velocity: 0, mass: 0 }
const speed = { velocity: 1, mass: 0 }
const mass = { velocity: 0, mass: 1 }
const momentum = { velocity: 1, mass: 1 }

function impactFields(rigid: boolean) {
  const fields = new Map<string, Term>()
  function add(name: string, code: string, unit: Unit, degree = 1) {
    fields.set(name, { code, unit, degree, places: 0 })
  }
  add('mu', 'measured.mu', scalar)
  add('mm_s', 'measured.s', speed)
  const axes = ['x', 'y', 'z']
  if (rigid) {
    add('kg', 'measured.s', mass)
    add('restitution', 'measured.restitution', scalar)
    add('threshold', 'measured.threshold', speed)
    for (const axis of axes) add('normal.' + axis, 'measured.normal.' + axis, scalar)
  }
  for (const [label, field] of Object.entries({ before: 'initial', after: 'final', impulse: 'push' })) {
    const unit = rigid && label === 'impulse' ? momentum : speed
    const vector = 'measured.' + field
    const names = rigid ? axes : ['n', 'u', 'v']
    names.forEach((name, i) => add(label + '.' + name, vector + '.' + axes[i], unit))
    if (rigid) add(label + '.n', '(Contact.dot ' + vector + ' measured.normal)', unit, 2)
  }
  return fields
}
const relations = new Map([
  ['==', '='],
  ['<=', '≤'],
  ['>=', '≥'],
  ['<', '<'],
  ['>', '>'],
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
    return x.places === places ? binary : '(' + binary + ' * (10 : Int) ^ ' + (places - x.places) + ')'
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
  return { degree, unit, code, places: a.places + b.places }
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
      return { ...x, code: '(-' + x.code + ')' }
    }
    if (token === '(' || token === 'sq' || token === 'abs') {
      if (token !== '(' && tokens[i++] !== '(') throw Error('Expected (')
      const x = sum()
      if (tokens[i++] !== ')') throw Error('Expected )')
      if (token === 'sq') return product(x, x, '(' + x.code + ' ^ 2)')
      if (token === 'abs') return { ...x, code: '(Int.ofNat (Int.natAbs ' + x.code + '))' }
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
          unit: numerator === 0n ? null : scalar,
          code: '(' + numerator + ' * measured.s)',
        }
      }
      const n = Number(digits)
      return { degree: 1, places: 0, unit: n === 0 ? null : scalar, code: '(' + literal(n) + ' : Int)' }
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
      a = { degree, places, unit, code: '(' + left + ' ' + op + ' ' + right + ')' }
    }
    return a
  }
  const a = sum()
  const op = relations.get(tokens[i++])
  if (!op) throw Error('Expected a comparison')
  const { left, right, unit } = align(a, sum())
  if (i !== tokens.length) throw Error('Unexpected token ' + tokens[i])
  if (!observed) throw Error('Expected an observed impact field')
  return {
    predicate: left + ' ' + op + ' ' + right,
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
      const { predicate, velocityPower, massPower } = compile(
        fields,
        expression,
        (x) => '@' + (constants.push(x) - 1) + '@',
      )
      return {
        name,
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
  return { checks, constants, formulaChecks: checks.map(({ statement, ...metadata }) => metadata) }
}
