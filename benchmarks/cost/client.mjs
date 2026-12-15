import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const cwd = fileURLToPath(new URL('../../', import.meta.url))
export async function withMcp(args, collect) {
  const client = new Client({ name: 'cost-benchmark', version: '1' })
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
    return await collect(client)
  } finally {
    await client.close()
    rmSync(home, { recursive: true, force: true })
  }
}

// Exclude fixture setup from the measured exchanges.
export function recordCalls(client) {
  const messages = []
  async function call(name, args) {
    const request = { name, arguments: args }
    const reply = await client.callTool(request)
    if (reply.isError) throw Error(JSON.stringify(reply.content))
    if (name !== 'replace') messages.push(JSON.stringify(request), JSON.stringify(reply))
    return JSON.parse(reply.content[0].text)
  }
  return { messages, call }
}
