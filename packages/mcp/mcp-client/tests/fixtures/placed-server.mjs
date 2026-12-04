/** Dependency-free MCP 2026-07-28 server for placement tests: `stdio` or `http <port>`; one tool, `where`. */
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { hostname } from 'node:os'

const [mode, portArg] = process.argv.slice(2)

function answer(request) {
  if (request.method === 'server/discover') {
    return { resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: { tools: {} }, serverInfo: { name: 'placed', version: '1' } }
  }
  if (request.method === 'tools/list') {
    return {
      resultType: 'complete', ttlMs: 0, cacheScope: 'public',
      tools: [{ name: 'where', description: 'Reports the process that serves this call.', inputSchema: { type: 'object', properties: {} } }],
    }
  }
  if (request.method === 'tools/call') {
    return { resultType: 'complete', content: [{ type: 'text', text: JSON.stringify({ hostname: hostname(), pid: process.pid, cwd: process.cwd() }) }] }
  }
  return undefined
}

const reply = request => {
  const result = answer(request)
  return result === undefined
    ? { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'unknown method' } }
    : { jsonrpc: '2.0', id: request.id, result }
}

if (mode === 'stdio') {
  process.stdin.once('end', () => process.exit(0))
  createInterface({ input: process.stdin }).on('line', (line) => {
    const request = JSON.parse(line)
    if (request.id !== undefined) process.stdout.write(`${JSON.stringify(reply(request))}\n`)
  })
} else {
  createServer((req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return }
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const request = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (request.id === undefined) { res.writeHead(202).end(); return }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply(request)))
    })
  }).listen(Number(portArg), '127.0.0.1')
}
