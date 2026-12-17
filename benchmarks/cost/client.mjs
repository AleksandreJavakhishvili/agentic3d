import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const cwd = fileURLToPath(new URL('../../', import.meta.url))
export async function withMcp(args, collect, command = process.execPath, extraEnv = {}) {
  const client = new Client({ name: 'cost-benchmark', version: '1' })
  const home = mkdtempSync(join(tmpdir(), 'agentic3d-discovery-'))
  try {
    await client.connect(
      new StdioClientTransport({
        command,
        cwd,
        args: command === process.execPath ? ['--import', 'tsx', 'src/mcp.ts', ...args] : args,
        env: { ...extraEnv, AGENTIC3D_HOME: home, PATH: process.env.PATH ?? '' },
      }),
    )
    return await collect(client)
  } finally {
    await client.close()
    rmSync(home, { recursive: true, force: true })
  }
}

// Exclude fixture setup from the measured exchanges.
export function recordCalls(client, { includeSetup = false, indexed = false } = {}) {
  const messages = []
  async function call(name, args) {
    const request = indexed
      ? { name: 'invoke', arguments: { tool: name, args } }
      : { name, arguments: args }
    const reply = await client.callTool(request)
    if (reply.isError) throw Error(JSON.stringify(reply.content))
    if (includeSetup || name !== 'replace') messages.push(JSON.stringify(request), JSON.stringify(reply))
    return JSON.parse(reply.content[0].text)
  }
  return { messages, call }
}

export function normalize(messages) {
  return messages.map((message, i) => {
    if (i % 2 === 0) return message
    const reply = JSON.parse(message)
    const result = JSON.parse(reply.content[0].text)
    for (const receipt of [result, ...(result.shots ?? [])]) {
      for (const key of ['png', 'manifest', 'asset', 'project', 'replay']) {
        if (typeof receipt[key] === 'string') receipt[key] = basename(receipt[key])
      }
      if (receipt.renderId) receipt.renderId = 'render-id'
      if ('elapsedMs' in receipt) receipt.elapsedMs = 0
    }
    reply.content[0].text = JSON.stringify(result)
    return JSON.stringify(reply)
  })
}
