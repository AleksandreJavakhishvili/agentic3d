import { readFileSync } from 'node:fs'
import { commands, execute } from './commands.js'
import { describeInput, selectedCommands } from './discovery.js'
import { Store } from './store.js'

const args = process.argv.slice(2)
const compact = args[0] === '--compact'
if (compact) args.shift()
const [name, arg, path] = args
async function main() {
  if (!name || name === 'help') {
    if (arg) return describeInput({ command: arg, path, full: !compact })
    return Object.fromEntries(
      selectedCommands().map((command) => {
        if (compact) return [command, commands[command].description]
        const { description, input } = describeInput({ command, full: true })
        return [command, { description, input }]
      }),
    )
  }
  const store = new Store()
  try {
    return await execute(store, name, JSON.parse(arg === '-' ? readFileSync(0, 'utf8') : (arg ?? '{}')))
  } finally {
    store.close()
  }
}
try {
  console.log(JSON.stringify(await main(), null, compact ? undefined : 2))
} catch (e) {
  console.error(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
  process.exitCode = 1
}
