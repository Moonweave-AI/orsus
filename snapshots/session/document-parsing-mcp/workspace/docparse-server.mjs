/** Stand-in for the docparse MCP server of the env-docparse-* images: the real tool listing and a fixed parse result. */
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'))
const SHA256 = '17e96f1fc968dab5268b5073c3e14c5f421ecc37cb7e5c3a2d90602b894a5fa3'
const DIR = `/workspace/parsed/${SHA256}/grobid`
const PARSED = {
  kind: 'cantilune.parsed-document',
  version: 1,
  engine: 'grobid',
  engineVersion: '0.9.1',
  input: { path: '/workspace/paper.pdf', name: 'paper.pdf', sha256: SHA256, bytes: 2133 },
  output: { dir: DIR, markdown: `${DIR}/document.md`, manifest: `${DIR}/manifest.json`, figures: 0, tables: 1, references: 1, citations: 1 },
}

const lines = createInterface({ input: process.stdin })
lines.once('close', () => process.exit(0))
lines.on('line', (line) => {
  const request = JSON.parse(line)
  if (request.id === undefined) return
  let result
  switch (request.method) {
    case 'server/discover':
      result = { resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: { tools: {} }, serverInfo: { name: 'docparse', version: '1' } }
      break
    case 'tools/list':
      result = { resultType: 'complete', ...catalog, ttlMs: 0, cacheScope: 'public' }
      break
    case 'tools/call':
      if (request.params.name !== 'parse_document') throw new Error(`Unexpected docparse fixture tool: ${request.params.name}`)
      result = { resultType: 'complete', content: [{ type: 'text', text: JSON.stringify(PARSED) }], structuredContent: PARSED }
      break
    default:
      throw new Error(`Unexpected docparse fixture request: ${request.method}`)
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result })}\n`)
})
