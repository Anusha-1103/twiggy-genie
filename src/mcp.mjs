import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { definitions } from './schemas.mjs'
import { AppError } from './store.mjs'

export function registerTools(commerce, userId) {
  const server = new McpServer({ name: 'twiggy-commerce', version: '1.0.0' })
  for (const [name, { input, output, description }] of Object.entries(definitions)) {
    server.registerTool(name, {
      description, inputSchema: input,
      outputSchema: output,
      annotations: { readOnlyHint: ['search_restaurants', 'get_menu', 'view_cart', 'track_order'].includes(name) },
    }, async (args) => {
      try {
        const data = output.parse(commerce[name](userId, input.parse(args)))
        return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data }
      } catch (error) {
        if (!(error instanceof AppError)) throw error
        return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: error.code, message: error.message }) }] }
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
      return definitions[name].output.parse(result.structuredContent)
    },
  }
}
