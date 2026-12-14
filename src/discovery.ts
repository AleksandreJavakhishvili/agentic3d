import { z } from 'zod'
import { commands } from './commands.js'

export type CommandName = keyof typeof commands
export const lookupShape = z.strictObject({
  command: z.string().min(1),
  path: z
    .string()
    .optional()
    .describe('Dot-separated input fields. Use * for an array item or map value.'),
  full: z.boolean().optional().describe('Expand all descendants, even large project schemas.'),
})

export function selectedCommands(names?: string): CommandName[] {
  if (names === undefined) return Object.keys(commands) as CommandName[]
  return [...new Set(names.split(','))].map((name) => {
    if (!Object.hasOwn(commands, name)) throw Error('Unknown command ' + name)
    return name as CommandName
  })
}

type Schema = z.core.JSONSchema.JSONSchema
const large = (node: Schema) =>
  JSON.stringify(node).length > 800 && (node.type === 'object' || node.type === 'array')
const hint = (command: string, path: string) =>
  'Details: describe_input (' + command + ', ' + path + ') or CLI help ' + command + ' ' + path

// Keep original validators on every execution path. Only the advertised schema
// defers large containers to a second lookup.
export function compactSchema(name: CommandName) {
  const original = commands[name].schema
  const json = z.toJSONSchema(original, { io: 'input' })
  const fields: Record<string, z.ZodType> = { ...original.shape }
  for (const [key, node] of Object.entries(json.properties ?? {})) {
    if (typeof node === 'boolean' || !large(node)) continue
    const field = node.type === 'array' ? z.array(z.unknown()) : z.looseObject({})
    fields[key] = (json.required?.includes(key) ? field : field.optional()).describe(hint(name, key))
  }
  return z.strictObject(fields)
}

export function describeInput(
  request: z.input<typeof lookupShape>,
  allowed: CommandName[] = selectedCommands(),
) {
  const { command, path, full } = lookupShape.parse(request)
  const name = allowed.find((key) => key === command)
  if (!name) throw Error('Unknown command ' + command)
  const entry = commands[name]
  let node: Schema = z.toJSONSchema(entry.schema, { io: 'input' })
  if (path !== undefined) {
    for (const part of path.split('.')) {
      const child: unknown =
        part === '*'
          ? node.type === 'array'
            ? node.items
            : node.additionalProperties
          : node.properties && Object.hasOwn(node.properties, part)
            ? node.properties[part]
            : undefined
      if (!child || typeof child !== 'object' || Array.isArray(child))
        throw Error('Unknown input path ' + path + ' for ' + name)
      node = child as Schema
    }
  }
  if (!full && node.properties) {
    for (const [key, child] of Object.entries(node.properties)) {
      if (typeof child !== 'boolean' && large(child)) {
        const next = path ? path + '.' + key : key
        node.properties[key] = { type: child.type, description: hint(name, next) }
      }
    }
  }
  return { command: name, description: entry.description, ...(path ? { path } : {}), input: node }
}
