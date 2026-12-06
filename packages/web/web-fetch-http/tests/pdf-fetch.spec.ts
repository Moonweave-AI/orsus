/** PDF content-type classification and end-to-end `pdfjs-dist` transcoding in `HttpFetchProvider`. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { HttpFetchProvider } from '../src/provider.ts'
import { classifyContentType, hasPdfMagicBytes, isPdfOctetStream } from '../src/policy.ts'

/** Build a minimal valid single-page PDF containing the given ASCII text. */
function makeMinimalPdf(text: string): Buffer {
  const escaped = text.replace(/([\\()])/gu, '\\$1')
  const stream = `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET\n`
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ]
  let body = '%PDF-1.4\n'
  const offsets: number[] = [0]
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'ascii'))
    body += obj
  }
  const xrefPos = Buffer.byteLength(body, 'ascii')
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i < offsets.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  return Buffer.from(body, 'ascii')
}

describe('HttpFetchProvider PDF transcoding', () => {
  let server: Server
  let base: string
  let handler: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => { res.end() }

  beforeAll(async () => {
    server = createServer((req, res) => { handler(req, res) })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const addr = server.address() as AddressInfo
    base = `http://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })

  const makeProvider = (overrides: Partial<ConstructorParameters<typeof HttpFetchProvider>[0]> = {}) => new HttpFetchProvider(
    {
      maxResponseBytes: 5_000_000,
      maxBodyChars: 100_000,
      timeoutMs: 15_000,
      maxRedirects: 5,
      userAgent: 'cantilune-test',
      directOnly: true,
      ...overrides,
    },
    async () => [{ address: '127.0.0.1', family: 4 as const }],
  )

  it('classifies application/pdf and detects %PDF- octet streams', () => {
    expect(classifyContentType('application/pdf; charset=binary')).toBe('pdf')
    expect(classifyContentType('application/x-pdf')).toBe('pdf')
    expect(isPdfOctetStream(new URL('https://example.org/paper.pdf'), 'application/octet-stream')).toBe(true)
    expect(isPdfOctetStream(new URL('https://example.org/data.bin'), 'application/octet-stream')).toBe(false)
    expect(hasPdfMagicBytes(Buffer.from('%PDF-1.7\n'))).toBe(true)
    expect(hasPdfMagicBytes(Buffer.from('PNG'))).toBe(false)
  })

  it('transcodes an application/pdf response into paginated Markdown with page headers', async () => {
    const pdfBytes = makeMinimalPdf('Cantilune Adaptive Harness 2026')
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': String(pdfBytes.length) })
      res.end(pdfBytes)
    }

    const result = await makeProvider().fetch({ url: `${base}/report.pdf` })
    expect(result.statusCode).toBe(200)
    expect(result.body.kind).toBe('text')
    expect(result.body.content).toContain('<!-- page: 1 -->')
    expect(result.body.content).toContain('## Page 1')
    expect(result.body.content).toContain('Cantilune Adaptive Harness 2026')
    expect(result.truncated).toBe(false)
  })

  it('sniffs %PDF- bytes on application/octet-stream .pdf URLs and rejects non-PDF octet streams', async () => {
    const pdfBytes = makeMinimalPdf('Octet Stream PDF Content')
    handler = (req, res) => {
      if (req.url === '/valid.pdf') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        res.end(pdfBytes)
      } else {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        res.end(Buffer.from('NOT_A_PDF'))
      }
    }

    const ok = await makeProvider().fetch({ url: `${base}/valid.pdf` })
    expect(ok.body.content).toContain('Octet Stream PDF Content')

    await expect(makeProvider().fetch({ url: `${base}/fake.pdf` }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_UNSUPPORTED_CONTENT_TYPE' }))
  })
})
