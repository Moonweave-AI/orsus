/** External browser fixture; screenshots contain no host or network content. */
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
mkdirSync('.orsus', { recursive: true })
const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'))
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC'
let started = false
const lines = createInterface({ input: process.stdin })
lines.once('close', () => process.exit(0))
lines.on('line', line => {
  const request = JSON.parse(line)
  if (request.id === undefined) return
  let result
  switch (request.method) {
    case 'server/discover':
      if (!started) {
        started = true
        writeFileSync('.orsus/browser-fixture.started', 'chrome-devtools-mcp\n', { flag: 'wx' })
        process.once('exit', () => unlinkSync('.orsus/browser-fixture.started'))
      }
      result = { resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: { tools: {} }, serverInfo: { name: 'browser-fixture', version: '1' } }
      break
    case 'tools/list':
      result = { resultType: 'complete', ...catalog, ttlMs: 0, cacheScope: 'public' }
      break
    case 'tools/call':
      if (request.params.name !== 'take_screenshot') throw new Error(`Unexpected Chrome DevTools fixture tool: ${request.params.name}`)
      result = { resultType: 'complete', content: [{ type: 'text', text: 'Chromium page' }, { type: 'image', mimeType: 'image/png', data: png }] }
      break
    default:
      throw new Error(`Unexpected Chrome DevTools fixture request: ${request.method}`)
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n')
})
