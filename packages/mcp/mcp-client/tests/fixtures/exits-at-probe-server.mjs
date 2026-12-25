/** Stdio server of the `initialize` handshake that ends when it receives any earlier request. */
import { createInterface } from 'node:readline'

const [mode] = process.argv.slice(2)
let initialized = false
process.stdin.once('end', () => process.exit(0))

createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line)
  if (request.id === undefined) return
  if (request.method === 'initialize') {
    if (mode === 'broken') process.exit(3)
    initialized = true
    respond(request.id, {
      protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'older', version: '1' },
    })
    return
  }
  if (!initialized) process.exit(1)
  respond(request.id, { tools: [{ name: 'ping', inputSchema: { type: 'object' } }] })
})

function respond(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
}
