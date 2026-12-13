import { readFileSync } from 'node:fs'
import { commands, execute } from './commands.js'
import { Store } from './store.js'
import { z } from 'zod'
const [name, arg = '{}'] = process.argv.slice(2)
const store = new Store()
try {
  const result =
    !name || name === 'help'
      ? Object.fromEntries(
          Object.entries(commands).map(([k, c]) => [
            k,
            { description: c.description, input: z.toJSONSchema(c.schema, { io: 'input' }) },
          ]),
        )
      : await execute(store, name, JSON.parse(arg === '-' ? readFileSync(0, 'utf8') : arg))
  console.log(JSON.stringify(result, null, 2))
} catch (e) {
  console.error(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
  process.exitCode = 1
} finally {
  store.close()
}
