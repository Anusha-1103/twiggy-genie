import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'
import { definitions, mcpOutput } from './schemas.mjs'
import { AppError } from './store.mjs'

export function registerTools(commerce, userId) {
  const server = new McpServer({ name: 'twiggy-commerce', version: '1.0.0' })
  for (const [name, { input, output, description }] of Object.entries(definitions)) {
    const resultSchema = mcpOutput(output)
    server.registerTool(name, {
      description: `${description} Unsupported argument names are reported in ignored_arguments.`,
      inputSchema: input.catchall(z.unknown()),
      outputSchema: resultSchema,
      annotations: { readOnlyHint: ['search_restaurants', 'get_menu', 'view_cart', 'track_order'].includes(name) },
    }, async (args) => {
      const ignored = Object.keys(args).filter((key) => !Object.hasOwn(input.shape, key))
      const metadata = ignored.length ? { ignored_arguments: ignored } : {}
      try {
        const data = commerce[name](userId, input.parse(args))
        const result = resultSchema.parse({ ...data, ...metadata })
        return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
      } catch (error) {
        if (!(error instanceof AppError)) throw error
        return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: error.code, message: error.message, ...metadata }) }] }
      }
    })
  }
  return server
}

export async function handleMcp(req, res, commerce) {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  const server = registerTools(commerce, req.userId)
  res.on('close', () => { void server.close() })
  await server.connect(transport)
  await transport.handleRequest(req, res, req.body)
}

export async function connectMcp(url, token) {
  const client = new Client({ name: 'twiggy-genie', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  })
  try {
    await client.connect(transport)
  } catch (error) {
    await client.close()
    throw error
  }
  return {
    list: () => client.listTools(),
    close: () => client.close(),
    async call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args })
      if (result.isError) {
        let details
        try { details = JSON.parse(result.content[0].text) } catch { details = {} }
        throw new AppError(details.code ?? 'TOOL_ERROR', details.message ?? 'The commerce tool rejected the request.')
      }
      return mcpOutput(definitions[name].output).parse(result.structuredContent)
    },
  }
}
