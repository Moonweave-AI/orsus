/**
 * Opt-in document-parsing e2e. It starts each selected `env-docparse-*` image with the isolation settings of the Docker
 * provider (no network, read-only root), drives its MCP server through the SDK client over `docker exec`, and parses two
 * generated fixtures: a born-digital paper with an equation, a table, and a reference, and an image-only page.
 *
 * Environment:
 * - `DSH_ENV_IMAGE_REGISTRY` registry prefix that serves the catalog images (for example `localhost:5001`); required.
 * - `DSH_DOCPARSE_E2E_ENGINES` comma list of `grobid`, `docling`, `mineru`, `olmocr`; default `grobid`, the one layer that
 *   fits a laptop. The others pull multi-gigabyte images (and `olmocr` needs a GPU), so they run only when named.
 * - `DSH_DOCPARSE_E2E_MEMORY` container memory limit; default `4g` for grobid and `8g` for the others.
 * - `DSH_DOCPARSE_E2E_LABEL` `key=value` label put on every container, so a caller can find and remove leftovers.
 * - `DSH_IMAGE_SMOKE_RUNTIME` container CLI, default `docker` then `podman`.
 * The test never closes a terminal in the environment; the container is removed with `rm -f`.
 */
import { execFile, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { ContentHash, type EvidenceService } from '@moonweaveai/dsh-experimental-evidence'
import { describe, expect, it } from 'vitest'
import { IMAGES_DIR } from './support.ts'
import { bornDigitalPaper, PAPER, scannedPage, SCANNED_TEXT } from './support/pdf-fixtures.ts'
import { loadCatalog, parseParsedDocument, parseParsedManifest, recordParsedDocument } from '../src/index.ts'

const run = promisify(execFile)
const ENGINES = ['grobid', 'docling', 'mineru', 'olmocr'] as const
type Engine = typeof ENGINES[number]
const PROTOCOL = '2026-07-28'
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const squash = (text: string): string => text.replace(/[\s\\{}]+/g, '')

function findRuntime(): string | undefined {
  const candidates = process.env.DSH_IMAGE_SMOKE_RUNTIME === undefined ? ['docker', 'podman'] : [process.env.DSH_IMAGE_SMOKE_RUNTIME]
  return candidates.find(command => spawnSync(command, ['version'], { stdio: 'ignore', timeout: 10_000 }).status === 0)
}

function selectedEngines(): Engine[] {
  const names = (process.env.DSH_DOCPARSE_E2E_ENGINES ?? 'grobid').split(',').map(name => name.trim()).filter(name => name !== '')
  const unknown = names.find(name => !ENGINES.some(engine => engine === name))
  if (unknown !== undefined) throw new Error(`DSH_DOCPARSE_E2E_ENGINES names an unknown engine: ${unknown}`)
  return ENGINES.filter(engine => names.includes(engine))
}

const runtime = findRuntime()
const registry = process.env.DSH_ENV_IMAGE_REGISTRY
const catalog = loadCatalog(`${IMAGES_DIR}images.json`)
const skipReason = runtime === undefined
  ? 'no container runtime (docker or podman) answered `version`'
  : registry === undefined
    ? 'DSH_ENV_IMAGE_REGISTRY is not set to the registry that serves the catalog images'
    : undefined
if (skipReason !== undefined) console.warn(`document-parsing e2e skipped: ${skipReason}`)

/** Write bytes to a path inside the container through stdin of `sh -c cat`. */
function putFile(id: string, path: string, bytes: Uint8Array): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(runtime!, ['exec', '-i', id, 'sh', '-c', `cat > ${path}`], { stdio: ['pipe', 'ignore', 'inherit'] })
    child.once('error', fail)
    child.once('close', (code) => {
      if (code === 0) done()
      else fail(new Error(`copy to ${path} exited ${String(code)}`))
    })
    child.stdin.end(bytes)
  })
}

async function getFile(id: string, path: string): Promise<Buffer> {
  const { stdout } = await run(runtime!, ['exec', id, 'cat', path], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 })
  return stdout
}

describe.skipIf(skipReason !== undefined)('document parsing images', () => {
  const paper = bornDigitalPaper()
  const scan = scannedPage()
  const paperHash = sha256(paper)

  it.each(selectedEngines())('%s parses a born-digital paper and handles a scanned page', async (engine) => {
    const entry = catalog.images.find(image => image.name === `env-docparse-${engine}`)
    expect(entry, `images.json lists env-docparse-${engine}`).toBeDefined()
    const [labelKey, labelValue] = (process.env.DSH_DOCPARSE_E2E_LABEL ?? 'dsh.test=docparse-e2e').split('=')
    const memory = process.env.DSH_DOCPARSE_E2E_MEMORY ?? (engine === 'grobid' ? '4g' : '8g')
    const { stdout } = await run(runtime!, [
      'run', '-d', '--label', `${labelKey}=${labelValue}`, '--network', 'none', '--read-only', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges:true', '--memory', memory,
      '--tmpfs', '/tmp:rw,nosuid,nodev,uid=1000,gid=1000', '--tmpfs', '/home/agent:rw,nosuid,nodev,uid=1000,gid=1000',
      '--tmpfs', '/workspace:rw,nosuid,nodev,uid=1000,gid=1000,size=512m,mode=0755',
      `${registry}/${entry!.ref}`, 'sleep', '3600',
    ], { timeout: 600_000 })
    const id = stdout.trim()
    try {
      await putFile(id, '/workspace/paper.pdf', paper)
      await putFile(id, '/workspace/scan.pdf', scan)
      const client = new Client({ name: 'docparse-e2e', version: '1' }, { versionNegotiation: { mode: { pin: PROTOCOL } } })
      await client.connect(new StdioClientTransport({
        command: runtime!,
        args: ['exec', '-i', id, 'node', '/opt/cantilune/docparse/docparse-mcp-server.mjs', '--config', '/opt/cantilune/docparse/docparse.json'],
      }))
      try {
        expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['parse_document'])
        const timeout = 1_800_000

        const result = await client.callTool({ name: 'parse_document', arguments: { path: '/workspace/paper.pdf' } }, undefined, { timeout })
        const block = (result.content as { type: string; text?: string }[]).find(item => item.type === 'text')
        expect(result.isError ?? false, block?.text).toBe(false)
        const parsed = parseParsedDocument(block!.text!)
        expect(parsed.engine).toBe(engine)
        expect(parsed.input.sha256).toBe(paperHash)
        expect(parsed.output.dir).toBe(`/workspace/parsed/${paperHash}/${engine}`)

        const added: Parameters<EvidenceService['addSource']>[0][] = []
        const ledger: Pick<EvidenceService, 'addSource'> = {
          addSource: (input) => {
            added.push(input)
            return Promise.reject(new Error('the fake ledger stores nothing'))
          },
        }
        await expect(recordParsedDocument(ledger, parsed)).rejects.toThrow('stores nothing')
        expect(added).toEqual([{ kind: 'file', locator: '/workspace/paper.pdf', contentHash: ContentHash(paperHash) }])

        const manifest = parseParsedManifest((await getFile(id, parsed.output.manifest)).toString('utf8'))
        for (const file of manifest.files) {
          const bytes = await getFile(id, `${parsed.output.dir}/${file.path}`)
          expect(sha256(bytes), file.path).toBe(file.sha256)
          expect(bytes.length, file.path).toBe(file.bytes)
        }

        const markdown = (await getFile(id, parsed.output.markdown)).toString('utf8')
        expect(markdown).toContain(PAPER.title)
        expect(squash(markdown)).toContain(squash(PAPER.equation))
        expect(parsed.output.tables).toBeGreaterThanOrEqual(1)
        const csv = manifest.files.filter(file => file.role === 'table')
        const tableText = squash((await getFile(id, `${parsed.output.dir}/${csv[0]!.path}`)).toString('utf8'))
        for (const row of [PAPER.tableHeader, ...PAPER.tableRows]) expect(tableText).toContain(squash(row.join(',')))
        if (engine === 'grobid') {
          expect(parsed.output.references).toBeGreaterThanOrEqual(1)
          const references = JSON.parse((await getFile(id, `${parsed.output.dir}/references.json`)).toString('utf8')) as {
            references: { title: string | null }[]
            citations: { context: string }[]
          }
          expect(references.references.map(reference => reference.title)).toContain('Algebraic connectivity of graphs')
          expect(references.citations[0]?.context).toContain('graph partitioning')
        }

        const scanned = await client.callTool({ name: 'parse_document', arguments: { path: '/workspace/scan.pdf' } }, undefined, { timeout })
        const scannedText = (scanned.content as { type: string; text?: string }[]).find(item => item.type === 'text')?.text ?? ''
        if (engine === 'grobid') {
          expect(scanned.isError).toBe(true)
          expect(scannedText).toMatch(/^NO_TEXT_LAYER:/)
        } else {
          expect(scanned.isError ?? false, scannedText).toBe(false)
          const ocr = parseParsedDocument(scannedText)
          expect(ocr.input.sha256).toBe(sha256(scan))
          expect(squash((await getFile(id, ocr.output.markdown)).toString('utf8')).toLowerCase()).toContain(squash(SCANNED_TEXT).toLowerCase())
        }
      } finally {
        await client.close()
      }
    } finally {
      await run(runtime!, ['rm', '-f', id], { timeout: 60_000 })
    }
  }, 3_600_000)
})
