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
          'Compare before, after or impulse components (.n, .u, .v) in mm/s, mu or numbers. Use mm_s for one mm/s, + - * sq() abs() and one of == < <= > >=.',
        ),
    }),
  )
  .min(1)
  .max(8)
  .refine((xs) => new Set(xs.map((x) => x.name)).size === xs.length, 'Expected distinct formula names')

const fields = new Map([
  ['mu', 'measured.mu'],
  ['mm_s', 'measured.s'],
])
for (const [label, field] of Object.entries({ before: 'initial', after: 'final', impulse: 'push' })) {
  for (const [axis, key] of Object.entries({ n: 'x', u: 'y', v: 'z' }))
    fields.set(label + '.' + axis, 'measured.' + field + '.' + key)
}
const relations = new Map([
  ['==', '='],
  ['<=', '≤'],
  ['>=', '≥'],
  ['<', '<'],
  ['>', '>'],
])

// Each numerator has denominator measured.s ^ degree. Track physical
// dimensions separately because even dimensionless readings are scaled.
type Term = { code: string; degree: number; velocity: number | null }
function align(a: Term, b: Term) {
  if (a.velocity !== null && b.velocity !== null && a.velocity !== b.velocity)
    throw Error('Incompatible units (mm/s)^' + a.velocity + ' and (mm/s)^' + b.velocity)
  const degree = Math.max(a.degree, b.degree)
  function scaled(x: Term) {
    return x.degree === degree ? x.code : '(' + x.code + ' * measured.s ^ ' + (degree - x.degree) + ')'
  }
  return { left: scaled(a), right: scaled(b), degree, velocity: a.velocity ?? b.velocity }
}
function product(degree: number, velocity: number | null, code: string): Term {
  if (degree > 8) throw Error('Formula degree exceeds 8')
  return { degree, velocity, code }
}

function compile(expression: string, literal: (x: number) => string) {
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
      if (token === 'sq')
        return product(2 * x.degree, x.velocity === null ? null : 2 * x.velocity, '(' + x.code + ' ^ 2)')
      if (token === 'abs') return { ...x, code: '(Int.ofNat (Int.natAbs ' + x.code + '))' }
      return x
    }
    if (token && /^\d/.test(token)) {
      const n = Number(token)
      if (token.length > 24) throw Error('Numeric literal exceeds 24 characters')
      return { degree: 1, velocity: n === 0 ? null : 0, code: '(' + literal(n) + ' : Int)' }
    }
    const code = fields.get(token)
    if (!code) throw Error('Expected a number or impact field, got ' + (token ?? 'end'))
    observed ||= token !== 'mm_s'
    return { degree: 1, velocity: token === 'mu' ? 0 : 1, code }
  }
  function multiply() {
    let a = atom()
    while (tokens[i] === '*') {
      i++
      const b = atom()
      a = product(
        a.degree + b.degree,
        a.velocity === null || b.velocity === null ? null : a.velocity + b.velocity,
        '(' + a.code + ' * ' + b.code + ')',
      )
    }
    return a
  }
  function sum() {
    let a = multiply()
    while (tokens[i] === '+' || tokens[i] === '-') {
      const op = tokens[i++]
      const { left, right, degree, velocity } = align(a, multiply())
      a = { degree, velocity, code: '(' + left + ' ' + op + ' ' + right + ')' }
    }
    return a
  }
  const a = sum()
  const op = relations.get(tokens[i++])
  if (!op) throw Error('Expected a comparison')
  const { left, right, velocity } = align(a, sum())
  if (i !== tokens.length) throw Error('Unexpected token ' + tokens[i])
  if (!observed) throw Error('Expected an observed impact field')
  return { predicate: left + ' ' + op + ' ' + right, velocityPower: velocity }
}

// Bind literals only after the common binary scale is known. The parser
// generates every placeholder, including its index.
export function compileFormulas(formulas: z.output<typeof impactFormulas> = []) {
  const constants: number[] = []
  const checks = formulas.map(({ name, expression }, index) => {
    try {
      const { predicate, velocityPower } = compile(
        expression,
        (x) => '@' + (constants.push(x) - 1) + '@',
      )
      return {
        name,
        velocityPower,
        statement: (literal: (x: number) => string) => {
          const claim = predicate.replace(/@(\d+)@/g, (_, i) => literal(constants[Number(i)]))
          return `theorem formula${index} : ${claim} := by decide +kernel`
        },
      }
    } catch (error) {
      throw Error('Formula ' + name + ': ' + (error as Error).message)
    }
  })
  return { checks, constants }
}
