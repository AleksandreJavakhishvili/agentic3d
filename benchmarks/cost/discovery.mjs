// Emit only public tool metadata. Use a fresh database for every server.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../../', import.meta.url))
function cli(...args) {
  return execFileSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
}
async function mcp(...args) {
  const client = new Client({ name: 'discovery-benchmark', version: '1' })
  const home = mkdtempSync(join(tmpdir(), 'agentic3d-discovery-'))
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        cwd,
        args: ['--import', 'tsx', 'src/mcp.ts', ...args],
        env: { AGENTIC3D_HOME: home, PATH: process.env.PATH ?? '' },
      }),
    )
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
  } finally {
    await client.close()
    rmSync(home, { recursive: true, force: true })
  }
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
