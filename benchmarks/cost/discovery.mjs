// Emit only public tool metadata. Use a fresh database for every server.
import { execFileSync } from 'node:child_process'
import { withMcp, cwd } from './client.mjs'
function cli(...args) {
  return execFileSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
}
async function mcp(...args) {
  return withMcp(args, async (client) => {
    const listing = JSON.stringify(await client.listTools())
    const responses = [listing]
    if (args.includes('--compact')) {
      const result = await client.callTool({
        name: 'describe_input',
        arguments: { command: 'render', path: 'changes.materials.*' },
      })
      if (result.isError) throw Error(JSON.stringify(result.content))
      responses.push(JSON.stringify(result))
    }
    return responses
  })
}
const compact = ['--compact', 'help']
console.log(
  JSON.stringify({
    cliFull: [cli('help')],
    cliFocused: [
      cli(...compact),
      cli(...compact, 'render'),
      cli(...compact, 'render', 'changes.materials.*'),
    ],
    mcpFull: await mcp(),
    mcpCompact: await mcp('--compact'),
    mcpSelected: await mcp('--compact', '--tools', 'inspect,edit,render'),
  }),
)
