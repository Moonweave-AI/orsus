/** One stateless public MCP tool call over the bounded feed transport. */

/** Response types required by the MCP Streamable HTTP protocol. */
export const PUBLIC_MCP_ACCEPT = 'application/json, text/event-stream'

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

/** Encode a call to a publisher's documented public read-only tool.
 * @param name - Tool name pinned by the adapter.
 * @param args - Tool arguments.
 * @returns The JSON-RPC request body.
 */
export function publicMcpRequest(name: string, args: Readonly<Record<string, string | number | readonly string[]>>): string {
  return JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
}

function responseMessage(body: string): string {
  if (body.trimStart().startsWith('{')) return body
  const events = body.replace(/\r\n?/g, '\n').split('\n\n').flatMap((event) => {
    const data = event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, ''))
    return data.length ? [data.join('\n')] : []
  })
  if (events.length !== 1 || !events[0]) throw new Error('Invalid public MCP response')
  return events[0]
}

function responseResult(body: string): Record<string, unknown> {
  const envelope = record(JSON.parse(responseMessage(body)))
  const result = record(envelope?.result)
  if (envelope?.jsonrpc !== '2.0' || envelope.id !== 1 || 'error' in envelope || !result || result.isError === true) {
    throw new Error('Public MCP tool call failed')
  }
  return result
}

function textContent(result: Record<string, unknown>): string {
  if (Array.isArray(result.content) && result.content.length === 1) {
    const text = record(result.content[0])
    if (text?.type === 'text' && typeof text.text === 'string') return text.text
  }
  throw new Error('Invalid public MCP tool result')
}

/** Decode the response for one fixed-id call, delivered as JSON or a finite SSE response.
 * @param body - Response buffered under the provider's request and byte budgets.
 * @returns One provider text block.
 */
export function publicMcpText(body: string): string {
  return textContent(responseResult(body))
}

/** Decode the response for one fixed-id call, delivered as JSON or a finite SSE response.
 * @param body - Response buffered under the provider's request and byte budgets.
 * @returns A structured result or one JSON object carried as text.
 */
export function publicMcpStructured(body: string): Record<string, unknown> {
  const result = responseResult(body)
  const structured = record(result.structuredContent)
  if (structured) return structured
  const decoded = record(JSON.parse(textContent(result)))
  if (decoded) return decoded
  throw new Error('Invalid public MCP tool result')
}
