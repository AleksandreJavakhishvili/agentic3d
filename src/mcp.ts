import pkg from '../package.json' with { type: 'json' }
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { readFile } from 'node:fs/promises'
import { Store } from './store.js'
import { commands } from './commands.js'
const store = new Store()
const server = new McpServer({ name: 'agentic3d', version: pkg.version })
for (const [name, command] of Object.entries(commands)) {
  server.registerTool(
    name,
    { description: command.description, inputSchema: command.schema },
    async (args: unknown) => {
      try {
        const result = await command.run(store, args)
        const text = { type: 'text' as const, text: JSON.stringify(result) }
        if (
          (name === 'render' || name === 'observe_game' || name === 'audit_game') &&
          result &&
          typeof result === 'object' &&
          'png' in result &&
          typeof result.png === 'string'
        ) {
          const image = await readFile(result.png)
          if (image.length < 3_000_000)
            return {
              content: [
                text,
                { type: 'image' as const, mimeType: 'image/png', data: image.toString('base64') },
              ],
            }
        }
        return { content: [text] }
      } catch (e) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: e instanceof Error ? e.message : String(e) }],
        }
      }
    },
  )
}
await server.connect(new StdioServerTransport())
