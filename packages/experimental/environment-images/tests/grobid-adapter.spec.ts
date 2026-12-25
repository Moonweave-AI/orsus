import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  AdapterError,
  convertTei,
  main,
  parseAdapterArgs,
  parseXml,
  readZip,
  run,
  startGrobid,
  type AdapterOptions,
} from '../images/docparse/grobid-adapter.mjs'
import { makeZip } from './support/zip.ts'

const TEI = `<?xml version="1.0" encoding="UTF-8"?>
<!-- generated -->
<TEI xmlns="http://www.tei-c.org/ns/1.0">
  <teiHeader><fileDesc><sourceDesc><biblStruct><analytic>
    <title level="a" type="main">Spectral &amp; Gap Bounds</title>
    <author><persName><forename type="first">Ada</forename><surname>Example</surname></persName></author>
    <author><persName></persName></author>
    <author></author>
  </analytic></biblStruct></sourceDesc></fileDesc>
  <profileDesc><abstract><div><p>We bound the gap.</p></div></abstract></profileDesc></teiHeader>
  <text><body>
    <div><head n="1">Introduction</head>
      <p>Graphs are partitioned with spectral methods <ref type="bibr" target="#b0">[1]</ref> and more <ref type="bibr" target="#b1">[2]</ref>. See <ref type="foot" target="#foot1">1</ref>.</p>
      <formula>E = m c^2 <label>(1)</label></formula>
      <list><item>first</item><item>second</item></list>
    </div>
    <div><head n="1.1">Detail</head><p><![CDATA[a < b]]> &#x41;&#66;&unknown;</p></div>
    <div><head>Unnumbered</head></div>
    <figure type="table"><head>Table 1</head><figDesc>Gaps.</figDesc>
      <table><row><cell>Family</cell><cell>Note</cell></row><row><cell>ring, "tight"</cell><cell>a|b</cell></row><row><cell>solo</cell></row></table></figure>
    <figure type="table"><head>Table 2</head><figDesc>Empty.</figDesc><table></table></figure>
    <figure><head>Figure 1:</head><figDesc>A plot.</figDesc><graphic url="assets/input-0.png"/></figure>
    <figure><head>Figure 2</head><figDesc>Missing image.</figDesc><graphic url="assets/missing.png"/></figure>
    <figure><head>Figure 3</head><figDesc>Odd type.</figDesc><graphic url="assets/input-1.svg"/></figure>
    <figure/>
  </body>
  <back><div><listBibl>
    <biblStruct xml:id="b0"><analytic><title level="a">Algebraic connectivity</title>
      <author><persName><forename>M</forename><surname>Fiedler</surname></persName></author><idno type="DOI">10.1/x</idno></analytic>
      <monogr><title level="j">Czech Math J</title><imprint><biblScope unit="volume">23</biblScope><biblScope unit="issue">2</biblScope>
        <biblScope unit="page" from="298" to="305"/><date type="published" when="1973-01-01"/></imprint></monogr>
      <note type="raw_reference">Fiedler 1973</note></biblStruct>
    <biblStruct xml:id="b1"><monogr><title level="m">A Book</title><author><persName><surname>Doe</surname></persName></author>
      <imprint><biblScope unit="page">12</biblScope></imprint></monogr></biblStruct>
    <biblStruct><analytic><title level="a">Same</title></analytic><monogr><title level="a">Same</title></monogr></biblStruct>
  </listBibl></div></back></text>
</TEI>`

const BASE: AdapterOptions = { input: '/in.pdf', output: '/out', requestTimeoutMs: 5000, maxAssetBytes: 1_000_000, grobidUrl: 'http://127.0.0.1:1' }

describe('parseAdapterArgs', () => {
  it('accepts the launch options and the remote option set', () => {
    const launch = parseAdapterArgs([
      '--input', 'a', '--output', 'b', '--home', 'h', '--java-home', 'j', '--heap-mib', '64', '--port', '1', '--admin-port', '2',
      '--temp-dir', 't', '--startup-timeout-ms', '3', '--request-timeout-ms', '4', '--max-asset-bytes', '5',
    ])
    expect(launch).toMatchObject({ input: 'a', heapMiB: 64, port: 1, adminPort: 2, maxAssetBytes: 5 })
    expect(parseAdapterArgs(['--input', 'a', '--output', 'b', '--grobid-url', 'u', '--request-timeout-ms', '4', '--max-asset-bytes', '5']).grobidUrl).toBe('u')
  })

  it.each([
    [['--nope', '1'], /invalid option --nope/],
    [['--input'], /invalid option --input/],
    [['--input', 'a', '--input', 'b'], /invalid option --input/],
    [['--input', 'a', '--output', 'b', '--grobid-url', 'u', '--request-timeout-ms', '0', '--max-asset-bytes', '5'], /positive integer/],
    [['--input', 'a', '--output', 'b', '--grobid-url', 'u', '--request-timeout-ms', '4'], /missing option for maxAssetBytes/],
  ])('rejects %j', (argv, message) => {
    expect(() => parseAdapterArgs(argv)).toThrow(message)
  })
})

describe('parseXml', () => {
  it('builds nodes, decodes entities, and keeps CDATA', () => {
    const root = parseXml('<?xml version="1.0"?><a x="1" y=\'2&amp;\'><b/>t &lt; &#65;<![CDATA[<c>]]></a>')
    expect(root).toMatchObject({ name: 'a', attrs: { x: '1', y: '2&' } })
    expect(root.children).toEqual([{ name: 'b', attrs: {}, children: [] }, 't < A', '<c>'])
  })

  it.each(['<a><b></a>', '<a></a></a>', '<a>', 'text only', ''])('rejects %j', (xml) => {
    expect(() => parseXml(xml)).toThrow(AdapterError)
  })
})

describe('convertTei', () => {
  const png = Buffer.from('png-bytes')
  const converted = convertTei(TEI, new Map([['input-0.png', png], ['input-1.svg', Buffer.from('<svg/>')]]))

  it('writes the title, authors, abstract, headings, formulas, and lists as Markdown', () => {
    expect(converted.markdown).toContain('# Spectral & Gap Bounds\n\nAda Example\n\n## Abstract\n\nWe bound the gap.')
    expect(converted.markdown).toContain('## 1 Introduction')
    expect(converted.markdown).toContain('### 1.1 Detail')
    expect(converted.markdown).toContain('## Unnumbered')
    expect(converted.markdown).toContain('E = m c^2 (1)')
    expect(converted.markdown).toContain('- first\n- second')
    expect(converted.markdown).toContain('a < b AB&unknown;')
  })

  it('writes tables as CSV with quoting and as padded Markdown with escaped pipes', () => {
    expect(converted.tables).toEqual([
      { name: 'table-0001.csv', csv: 'Family,Note\n"ring, ""tight""",a|b\nsolo\n' },
      { name: 'table-0002.csv', csv: '\n' },
    ])
    expect(converted.markdown).toContain('**Table 1: Gaps.** (tables/table-0001.csv)')
    expect(converted.markdown).toContain('| Family | Note |\n| --- | --- |\n| ring, "tight" | a\\|b |\n| solo |  |')
  })

  it('links figures that have a supported image asset and keeps captions of the others', () => {
    expect(converted.figures).toEqual([{ name: 'figure-0001.png', bytes: png }])
    expect(converted.markdown).toContain('![Figure 1: A plot.](figures/figure-0001.png)')
    expect(converted.markdown).toContain('*Figure 2: Missing image.*')
    expect(converted.markdown).toContain('*Figure 3: Odd type.*')
  })

  it('lists references and the citation contexts that point at them', () => {
    expect(converted.references.references).toEqual([
      {
        id: 'b0', title: 'Algebraic connectivity', authors: ['M Fiedler'], venue: 'Czech Math J', year: 1973, volume: '23', issue: '2',
        pages: '298-305', doi: '10.1/x', raw: 'Fiedler 1973',
      },
      { id: 'b1', title: 'A Book', authors: ['Doe'], venue: null, year: null, volume: null, issue: null, pages: '12', doi: null, raw: null },
      { id: null, title: 'Same', authors: [], venue: 'Same', year: null, volume: null, issue: null, pages: null, doi: null, raw: null },
    ])
    expect(converted.references.citations.map(({ refId, marker, section }) => ({ refId, marker, section }))).toEqual([
      { refId: 'b0', marker: '[1]', section: 'Introduction' },
      { refId: 'b1', marker: '[2]', section: 'Introduction' },
    ])
    expect(converted.references.citations[0]!.context).toContain('Graphs are partitioned')
  })

  it('accepts a minimal document and rejects one without text or with broken XML', () => {
    const minimal = convertTei('<TEI><text><body><p>Only text.</p></body></text></TEI>', new Map())
    expect(minimal).toMatchObject({ markdown: 'Only text.\n', tables: [], figures: [], references: { references: [], citations: [] } })
    expect(() => convertTei('<TEI><text><body/></text></TEI>', new Map())).toThrow(/no text/)
    expect(() => convertTei('<TEI>', new Map())).toThrow(/not well-formed/)
  })
})

describe('readZip', () => {
  it('reads stored and deflated entries and skips directories', () => {
    const zip = makeZip([{ name: 'dir/', data: '', method: 0 }, { name: 'dir/a.txt', data: 'alpha' }, { name: 'b.bin', data: 'beta', method: 0 }])
    expect([...readZip(zip, 100)].map(([name, data]) => [name, data.toString()])).toEqual([['dir/a.txt', 'alpha'], ['b.bin', 'beta']])
  })

  it.each([
    ['no end record', Buffer.alloc(40), /no end record/],
    ['an unsupported method', makeZip([{ name: 'a', data: 'x', method: 12 }]), /compression method 12/],
    ['output above the limit', makeZip([{ name: 'a', data: 'x'.repeat(50) }]), /more than 10 bytes/],
  ])('rejects %s', (_label, zip, message) => {
    expect(() => readZip(zip, 10)).toThrow(message)
  })

  it('rejects damaged directory and local headers and truncated entries', () => {
    const zip = makeZip([{ name: 'a', data: 'alpha', method: 0 }])
    const directory = zip.readUInt32LE(zip.length - 6)
    const badDirectory = Buffer.from(zip)
    badDirectory.writeUInt32LE(0, directory)
    expect(() => readZip(badDirectory, 100)).toThrow(/bad directory entry/)
    const badLocal = Buffer.from(zip)
    badLocal.writeUInt32LE(0, 0)
    expect(() => readZip(badLocal, 100)).toThrow(/bad local header/)
    const truncated = Buffer.from(zip)
    truncated.writeUInt32LE(9999, directory + 20)
    expect(() => readZip(truncated, 100000)).toThrow(/truncated entry/)
  })
})

describe('run and main', () => {
  let root: string
  let server: Server
  let handler: (path: string) => { status: number; body: Buffer | string }
  let options: AdapterOptions

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orsus-grobid-')))
    await writeFile(join(root, 'in.pdf'), '%PDF-fake')
    await mkdir(join(root, 'out'))
    server = createServer((request, response) => {
      request.resume()
      request.on('end', () => {
        const { status, body } = handler(request.url ?? '')
        response.writeHead(status).end(body)
      })
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    options = { ...BASE, input: join(root, 'in.pdf'), output: join(root, 'out'), grobidUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
    handler = () => ({ status: 200, body: makeZip([{ name: 'tei.xml', data: TEI }, { name: 'assets/input-0.png', data: 'png' }]) })
  })
  afterEach(async () => {
    server.closeAllConnections()
    await new Promise(done => server.close(done))
    await rm(root, { recursive: true, force: true })
  })

  it('writes the docparse layout from a GROBID response', async () => {
    await run(options)
    expect((await readdir(options.output)).sort()).toEqual(['document.md', 'figures', 'references.json', 'tables'])
    expect(await readFile(join(options.output, 'figures/figure-0001.png'), 'utf8')).toBe('png')
    const written = JSON.parse(await readFile(join(options.output, 'references.json'), 'utf8')) as { citations: unknown[] }
    expect(written.citations).toHaveLength(2)
  })

  it('exits 0 from main and reports failures through error.json', async () => {
    const argv = ['--input', options.input, '--output', options.output, '--grobid-url', options.grobidUrl!, '--request-timeout-ms', '5000', '--max-asset-bytes', '1000000']
    expect(await main(argv)).toBe(0)
    handler = () => ({ status: 500, body: '[GENERAL] x NO_BLOCKS' })
    await rm(options.output, { recursive: true })
    await mkdir(options.output)
    expect(await main(argv)).toBe(1)
    expect(JSON.parse(await readFile(join(options.output, 'error.json'), 'utf8')) as object).toMatchObject({ code: 'NO_TEXT_LAYER' })
  })

  it('maps other GROBID failures, archives without tei.xml, and unreadable input', async () => {
    handler = () => ({ status: 503, body: 'busy' })
    await expect(run(options)).rejects.toThrow(/GROBID answered 503/)
    handler = () => ({ status: 200, body: makeZip([{ name: 'other', data: 'x' }]) })
    await expect(run(options)).rejects.toMatchObject({ code: 'ASSETS_INVALID' })
    await expect(run({ ...options, input: join(root, 'missing.pdf') })).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await main(['--input', join(root, 'missing.pdf'), '--output', options.output, '--grobid-url', options.grobidUrl!,
      '--request-timeout-ms', '5000', '--max-asset-bytes', '10'])).toBe(1)
    expect(JSON.parse(await readFile(join(options.output, 'error.json'), 'utf8'))).toMatchObject({ message: 'GROBID adapter failed: ENOENT' })
  })

  it('fails main on bad arguments without an output directory to report into', async () => {
    expect(await main(['--bogus', '1'])).toBe(1)
  })
})

describe.skipIf(process.platform === 'win32')('startGrobid', () => {
  let root: string
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orsus-grobid-svc-')))
    await mkdir(join(root, 'grobid-service/bin'), { recursive: true })
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  async function install(script: string): Promise<AdapterOptions> {
    const path = join(root, 'grobid-service/bin/grobid-service')
    await writeFile(path, `#!${process.execPath}\n${script}`)
    await chmod(path, 0o755)
    const { grobidUrl: _remote, ...base } = BASE
    return { ...base, home: root, javaHome: '/jdk', heapMiB: 64, port: 0, adminPort: 0, tempDir: join(root, 'tmp/grobid'), startupTimeoutMs: 3000 }
  }

  const SERVE = `
const port = Number(/applicationConnectors\\[0\\]\\.port=(\\d+)/.exec(process.env.JAVA_OPTS)[1])
require('node:http').createServer((q, r) => r.end('true')).listen(port, '127.0.0.1')
process.on('SIGTERM', () => process.exit(0))`

  async function freePort(): Promise<number> {
    const probe = createServer()
    await new Promise<void>(done => probe.listen(0, '127.0.0.1', done))
    const { port } = probe.address() as AddressInfo
    await new Promise(done => probe.close(done))
    return port
  }

  it('starts the service on loopback with the configured heap, waits for it, and stops it', async () => {
    const options = { ...(await install(SERVE)), port: await freePort(), adminPort: await freePort() }
    const service = await startGrobid(options)
    expect(service.url).toBe(`http://127.0.0.1:${options.port}`)
    expect((await fetch(`${service.url}/api/isalive`)).ok).toBe(true)
    expect((await readdir(join(root, 'tmp'))).includes('grobid')).toBe(true)
    await service.stop()
    await service.stop()
    await expect(fetch(`${service.url}/api/isalive`)).rejects.toThrow()
  })

  it('runs the whole adapter against a launched service', async () => {
    const zip = makeZip([{ name: 'tei.xml', data: '<TEI><text><body><p>Launched.</p></body></text></TEI>' }]).toString('base64')
    const answer = `r.end(q.url === '/api/isalive' ? 'true' : Buffer.from('${zip}', 'base64'))`
    const installed = await install(SERVE.replace("r.end('true')", answer))
    const options = { ...installed, port: await freePort(), adminPort: await freePort() }
    await writeFile(join(root, 'in.pdf'), '%PDF')
    await mkdir(join(root, 'out'))
    await run({ ...options, input: join(root, 'in.pdf'), output: join(root, 'out') })
    expect(await readFile(join(root, 'out/document.md'), 'utf8')).toBe('Launched.\n')
  })

  it('reports an exit during startup with the last stderr text', async () => {
    const options = await install('process.stderr.write("no java here"); process.exit(3)')
    await expect(startGrobid(options)).rejects.toThrow(/exited during startup: no java here/)
  })

  it('stops a service that never answers and reports ENGINE_TIMEOUT', async () => {
    const options = { ...(await install("process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000)")), startupTimeoutMs: 700 }
    await expect(startGrobid(options)).rejects.toMatchObject({ code: 'ENGINE_TIMEOUT' })
  })
})
