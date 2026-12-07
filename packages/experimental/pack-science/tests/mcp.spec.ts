import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { hashContent } from '@moonweaveai/cantilune-experimental-evidence'
import { systemClock } from '@moonweaveai/cantilune-util-time'
import { SCIENCE_MCP_CONFIG_ENV, SCIENCE_MCP_TOOL_NAMES, startScienceMcpServer } from '../src/mcp.ts'
import type { ScienceTransport } from '../src/index.ts'

const encoder = new TextEncoder()

interface JsonRpcResponse {
  readonly id: number
  readonly result?: Record<string, unknown>
  readonly error?: { readonly code: number; readonly message: string }
}

function createRpcClient(stdin: PassThrough, stdout: PassThrough): {
  call(method: string, params?: Record<string, unknown>): Promise<JsonRpcResponse>
} {
  let nextId = 1
  const pending = new Map<number, (response: JsonRpcResponse) => void>()
  let buffer = ''
  stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let idx = buffer.indexOf('\n')
    while (idx >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (line !== '') {
        const msg = JSON.parse(line) as JsonRpcResponse
        if (typeof msg.id === 'number') {
          const resolve = pending.get(msg.id)
          if (resolve !== undefined) {
            pending.delete(msg.id)
            resolve(msg)
          }
        }
      }
      idx = buffer.indexOf('\n')
    }
  })
  return {
    call(method, params = {}) {
      const id = nextId++
      return new Promise<JsonRpcResponse>((resolve) => {
        pending.set(id, resolve)
        stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    },
  }
}

describe('science connectors unified MCP stdio server', () => {
  it('registers all read-only connector tools and returns SHA-256 evidence descriptors over stdio', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const transport: ScienceTransport = {
      async send(req) {
        if (req.url.includes('efetch.fcgi')) {
          return { status: 200, headers: {}, body: encoder.encode('>NP_000509.1\nMVLSPADKTN\n') }
        }
        if (req.url.includes('/molecule/CHEMBL25.json')) {
          return {
            status: 200,
            headers: {},
            body: encoder.encode(JSON.stringify({
              molecule_chembl_id: 'CHEMBL25',
              pref_name: 'ASPIRIN',
              molecule_structures: { canonical_smiles: 'CC(=O)Oc1ccccc1C(=O)O' },
            })),
          }
        }
        return { status: 404, headers: {}, body: encoder.encode('not found') }
      },
    }

    const handle = await startScienceMcpServer({
      env: {
        [SCIENCE_MCP_CONFIG_ENV]: JSON.stringify({
          contact: 'mcp@example.org',
          minIntervalMs: { 'ncbi-entrez': 0, chembl: 0 },
        }),
      },
      stdin,
      stdout,
      transport,
      clock: { ...systemClock, now: () => new Date(1_764_900_000_000) },
    })

    try {
      const client = createRpcClient(stdin, stdout)
      const init = await client.call('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      })
      expect(init.result?.serverInfo).toMatchObject({ name: 'science-connectors' })

      const listed = await client.call('tools/list')
      const tools = (listed.result?.tools ?? []) as readonly { name: string; annotations?: { readOnlyHint?: boolean } }[]
      expect(tools.map(t => t.name)).toEqual([...SCIENCE_MCP_TOOL_NAMES])
      for (const tool of tools) {
        expect(tool.annotations?.readOnlyHint).toBe(true)
      }

      const seqCall = await client.call('tools/call', {
        name: 'science_ncbi_sequence',
        arguments: { db: 'protein', id: 'NP_000509.1' },
      })
      const seqContent = (seqCall.result?.content as readonly { text: string }[])[0]?.text ?? ''
      const seqJson = JSON.parse(seqContent) as { sequenceHash: string; evidence: { contentHash: string; kind: string } }
      expect(seqJson.sequenceHash).toBe(hashContent('MVLSPADKTN'))
      expect(seqJson.evidence.kind).toBe('url')
      expect(seqJson.evidence.contentHash).toBe(seqJson.sequenceHash)

      const chemCall = await client.call('tools/call', {
        name: 'science_chembl_molecule',
        arguments: { chemblId: 'CHEMBL25' },
      })
      const chemText = (chemCall.result?.content as readonly { text: string }[])[0]?.text ?? ''
      expect(JSON.parse(chemText)).toMatchObject({
        chemblId: 'CHEMBL25',
        structureHash: hashContent('CC(=O)Oc1ccccc1C(=O)O'),
      })

      const errCall = await client.call('tools/call', {
        name: 'science_pdb_entry',
        arguments: { pdbId: '9ZZZ' },
      })
      expect(errCall.result?.isError).toBe(true)
      expect(((errCall.result?.content as readonly { text: string }[])[0]?.text ?? '')).toContain('PACK_SCIENCE_NOT_FOUND')
    } finally {
      await handle.close()
    }
  })

  it('refuses missing, malformed, or invalid DSH_SCIENCE_MCP_CONFIG without echoing secrets', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    await expect(startScienceMcpServer({ env: {}, stdin, stdout })).rejects.toMatchObject({ code: 'PACK_SCIENCE_CONFIG' })
    await expect(startScienceMcpServer({
      env: { [SCIENCE_MCP_CONFIG_ENV]: '{super-secret-galaxy-token' },
      stdin,
      stdout,
    })).rejects.toSatisfy((error: Error) => !error.message.includes('super-secret-galaxy-token'))
    await expect(startScienceMcpServer({
      env: { [SCIENCE_MCP_CONFIG_ENV]: '[]' },
      stdin,
      stdout,
    })).rejects.toMatchObject({ code: 'PACK_SCIENCE_CONFIG' })
  })
})
