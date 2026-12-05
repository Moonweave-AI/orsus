#!/usr/bin/env node
// GROBID adapter of the docparse MCP server: starts GROBID on loopback (or uses --grobid-url), sends the PDF to
// processFulltextAssetDocument without consolidation (no network), and converts the TEI result into the docparse output layout.
// GROBID reads the PDF text layer and runs no OCR, so a scanned page fails with NO_TEXT_LAYER. GROBID writes no LaTeX:
// formulas stay plain text in document.md.
import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'

const OPTIONS = {
  '--input': 'input',
  '--output': 'output',
  '--grobid-url': 'grobidUrl',
  '--home': 'home',
  '--java-home': 'javaHome',
  '--heap-mib': 'heapMiB',
  '--port': 'port',
  '--admin-port': 'adminPort',
  '--temp-dir': 'tempDir',
  '--startup-timeout-ms': 'startupTimeoutMs',
  '--request-timeout-ms': 'requestTimeoutMs',
  '--max-asset-bytes': 'maxAssetBytes',
}
const NUMERIC = new Set(['heapMiB', 'port', 'adminPort', 'startupTimeoutMs', 'requestTimeoutMs', 'maxAssetBytes'])
const FIGURE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp']

/** Failure written to error.json by the entry point. */
export class AdapterError extends Error {
  /**
   * @param {string} code - upper-case error code.
   * @param {string} message - message for the model.
   */
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/**
 * Parse adapter arguments.
 * @param {string[]} argv - arguments after the script name.
 * @returns {object} the validated options; `grobidUrl` replaces the launch options.
 * @throws {AdapterError} ADAPTER_CONFIG_INVALID for an unknown, repeated, or missing option or a non-positive number.
 */
export function parseAdapterArgs(argv) {
  const options = {}
  for (let index = 0; index < argv.length; index += 2) {
    const key = OPTIONS[argv[index]]
    const value = argv[index + 1]
    if (key === undefined || value === undefined || options[key] !== undefined) throw new AdapterError('ADAPTER_CONFIG_INVALID', `invalid option ${argv[index]}`)
    if (NUMERIC.has(key)) {
      const number = Number(value)
      if (!Number.isSafeInteger(number) || number <= 0) throw new AdapterError('ADAPTER_CONFIG_INVALID', `${argv[index]} must be a positive integer`)
      options[key] = number
    } else {
      options[key] = value
    }
  }
  const required = ['input', 'output', 'requestTimeoutMs', 'maxAssetBytes', ...(options.grobidUrl === undefined ? ['home', 'javaHome', 'heapMiB', 'port', 'adminPort', 'tempDir', 'startupTimeoutMs'] : [])]
  const missing = required.find(key => options[key] === undefined)
  if (missing !== undefined) throw new AdapterError('ADAPTER_CONFIG_INVALID', `missing option for ${missing}`)
  return options
}

// ---- XML ----

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decode(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name) => {
    if (name.startsWith('#x')) return String.fromCodePoint(Number.parseInt(name.slice(2), 16))
    if (name.startsWith('#')) return String.fromCodePoint(Number(name.slice(1)))
    return ENTITIES[name] ?? match
  })
}

/**
 * Parse well-formed XML into `{ name, attrs, children }` nodes; children are nodes or strings.
 * @param {string} xml - document text.
 * @returns {object} the root element.
 * @throws {AdapterError} TEI_INVALID for mismatched tags or no root.
 */
export function parseXml(xml) {
  const root = { name: '#root', attrs: {}, children: [] }
  const stack = [root]
  const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<(\/)?([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/)?>|([^<]+)/g
  for (const match of xml.matchAll(token)) {
    const [, cdata, closing, name, attrText, selfClosing, text] = match
    const top = stack.at(-1)
    if (cdata !== undefined) top.children.push(cdata)
    else if (text !== undefined) top.children.push(decode(text))
    else if (name !== undefined && closing === undefined) {
      const attrs = {}
      for (const attr of attrText.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[attr[1]] = decode(attr[2] ?? attr[3])
      const node = { name, attrs, children: [] }
      top.children.push(node)
      if (selfClosing === undefined) stack.push(node)
    } else if (name !== undefined) {
      if (stack.length < 2 || top.name !== name) throw new AdapterError('TEI_INVALID', `the GROBID result is not well-formed XML (</${name}>)`)
      stack.pop()
    }
  }
  const element = root.children.find(child => typeof child !== 'string')
  if (stack.length !== 1 || element === undefined) throw new AdapterError('TEI_INVALID', 'the GROBID result is not well-formed XML')
  return element
}

const elements = (node, name) => node.children.filter(child => typeof child !== 'string' && child.name === name)
const first = (node, ...path) => path.reduce((current, name) => current === undefined ? undefined : elements(current, name)[0], node)
const textOf = node => typeof node === 'string' ? node : node.children.map(textOf).join('')
const clean = text => text.replace(/\s+/g, ' ').trim()
function descendants(node, predicate, found = []) {
  for (const child of node.children) {
    if (typeof child === 'string') continue
    if (predicate(child)) found.push(child)
    descendants(child, predicate, found)
  }
  return found
}

// ---- TEI to the docparse layout ----

function personName(author) {
  const person = first(author, 'persName')
  if (person === undefined) return undefined
  const name = clean([...elements(person, 'forename'), ...elements(person, 'surname')].map(textOf).join(' '))
  return name === '' ? undefined : name
}

function csvCell(value) {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

function markdownCell(value) {
  return value.replaceAll('|', '\\|')
}

function tableRows(table) {
  return elements(table, 'row').map(row => elements(row, 'cell').map(cell => clean(textOf(cell))))
}

function reference(biblStruct) {
  const analytic = first(biblStruct, 'analytic')
  const monogr = first(biblStruct, 'monogr')
  const imprint = monogr === undefined ? undefined : first(monogr, 'imprint')
  const titleOf = (parent, level) => parent === undefined ? undefined : elements(parent, 'title').find(title => level === undefined || title.attrs.level === level)
  const mainTitle = titleOf(analytic) ?? titleOf(monogr)
  const venue = titleOf(monogr, 'j') ?? titleOf(monogr, 'm') ?? (analytic === undefined ? undefined : titleOf(monogr))
  const scope = unit => imprint === undefined ? undefined : elements(imprint, 'biblScope').find(entry => entry.attrs.unit === unit)
  const page = scope('page')
  const date = imprint === undefined ? undefined : first(imprint, 'date')
  const year = /^\d{4}/.exec(date?.attrs.when ?? '')?.[0]
  const idno = type => descendants(biblStruct, node => node.name === 'idno' && node.attrs.type === type)[0]
  const raw = descendants(biblStruct, node => node.name === 'note' && node.attrs.type === 'raw_reference')[0]
  const authors = [...(analytic === undefined ? [] : elements(analytic, 'author')), ...(analytic === undefined && monogr !== undefined ? elements(monogr, 'author') : [])]
    .map(personName).filter(name => name !== undefined)
  return {
    id: biblStruct.attrs['xml:id'] ?? null,
    title: mainTitle === undefined ? null : clean(textOf(mainTitle)),
    authors,
    venue: venue === undefined || venue === mainTitle ? null : clean(textOf(venue)),
    year: year === undefined ? null : Number(year),
    volume: scope('volume') === undefined ? null : clean(textOf(scope('volume'))),
    issue: scope('issue') === undefined ? null : clean(textOf(scope('issue'))),
    pages: page === undefined ? null : page.attrs.from === undefined ? clean(textOf(page)) : `${page.attrs.from}-${page.attrs.to ?? page.attrs.from}`,
    doi: idno('DOI') === undefined ? null : clean(textOf(idno('DOI'))),
    raw: raw === undefined ? null : clean(textOf(raw)),
  }
}

/**
 * Convert a GROBID TEI document into the docparse output.
 * @param {string} tei - TEI XML from GROBID.
 * @param {ReadonlyMap<string, Buffer>} assets - figure image bytes keyed by the base name GROBID used.
 * @returns {{ markdown: string, tables: string[], figures: { name: string, bytes: Buffer }[], references: object }} files to write.
 * @throws {AdapterError} TEI_INVALID when the TEI is not well-formed or holds no text.
 */
export function convertTei(tei, assets) {
  const root = parseXml(tei)
  const header = first(root, 'teiHeader')
  const bibl = header === undefined ? undefined : first(header, 'fileDesc', 'sourceDesc', 'biblStruct')
  const analytic = bibl === undefined ? undefined : first(bibl, 'analytic')
  const title = analytic === undefined ? undefined : elements(analytic, 'title').find(entry => entry.attrs.type === 'main')
  const authors = analytic === undefined ? [] : elements(analytic, 'author').map(personName).filter(name => name !== undefined)
  const abstract = header === undefined ? undefined : first(header, 'profileDesc', 'abstract')
  const lines = []
  if (title !== undefined) lines.push(`# ${clean(textOf(title))}`, '')
  if (authors.length > 0) lines.push(authors.join(', '), '')
  if (abstract !== undefined && clean(textOf(abstract)) !== '') lines.push('## Abstract', '', clean(textOf(abstract)), '')

  const tables = []
  const figures = []
  const citations = []
  let section = null
  const emitFigure = (figure) => {
    const caption = clean(textOf(first(figure, 'figDesc') ?? { children: [] }))
    const label = clean(textOf(first(figure, 'head') ?? { children: [] })).replace(/\s*:$/, '')
    const table = first(figure, 'table')
    if (figure.attrs.type === 'table' && table !== undefined) {
      const rows = tableRows(table)
      const name = `table-${String(tables.length + 1).padStart(4, '0')}.csv`
      tables.push({ name, csv: `${rows.map(row => row.map(csvCell).join(',')).join('\n')}\n` })
      lines.push(`**${[label, caption].filter(Boolean).join(': ')}** (tables/${name})`, '')
      if (rows.length > 0) {
        const width = Math.max(...rows.map(row => row.length))
        const pad = row => Array.from({ length: width }, (_, index) => markdownCell(row[index] ?? ''))
        lines.push(`| ${pad(rows[0]).join(' | ')} |`, `| ${pad(rows[0]).map(() => '---').join(' | ')} |`, ...rows.slice(1).map(row => `| ${pad(row).join(' | ')} |`), '')
      }
      return
    }
    const graphic = first(figure, 'graphic')
    const asset = graphic === undefined ? undefined : assets.get(basename(graphic.attrs.url ?? ''))
    if (asset !== undefined && FIGURE_EXTENSIONS.includes(extname(graphic.attrs.url).toLowerCase())) {
      const name = `figure-${String(figures.length + 1).padStart(4, '0')}${extname(graphic.attrs.url).toLowerCase()}`
      figures.push({ name, bytes: asset })
      lines.push(`![${[label, caption].filter(Boolean).join(': ')}](figures/${name})`, '')
    } else if (caption !== '' || label !== '') {
      lines.push(`*${[label, caption].filter(Boolean).join(': ')}*`, '')
    }
  }
  const inline = (node) => {
    for (const child of node.children) {
      if (typeof child !== 'string' && child.name === 'ref' && child.attrs.type === 'bibr' && child.attrs.target?.startsWith('#')) {
        citations.push({ refId: child.attrs.target.slice(1), marker: clean(textOf(child)), context: clean(textOf(node)), section })
      } else if (typeof child !== 'string') inline(child)
    }
  }
  const blocks = (node) => {
    for (const child of node.children) {
      if (typeof child === 'string') continue
      if (child.name === 'head') {
        const number = child.attrs.n
        section = clean(textOf(child))
        const depth = number === undefined ? 1 : number.split('.').length
        lines.push(`${'#'.repeat(Math.min(depth + 1, 6))} ${[number, section].filter(Boolean).join(' ')}`, '')
      } else if (child.name === 'p' || child.name === 'formula') {
        inline(child)
        lines.push(clean(textOf(child)), '')
      } else if (child.name === 'list') {
        for (const item of elements(child, 'item')) lines.push(`- ${clean(textOf(item))}`)
        lines.push('')
      } else if (child.name === 'figure') emitFigure(child)
      else blocks(child)
    }
  }
  const body = first(root, 'text', 'body')
  if (body !== undefined) blocks(body)
  const markdown = `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`
  if (markdown.trim() === '') throw new AdapterError('TEI_INVALID', 'GROBID returned no text')
  const back = first(root, 'text', 'back')
  const list = back === undefined ? [] : descendants(back, node => node.name === 'biblStruct')
  return { markdown, tables, figures, references: { references: list.map(reference), citations } }
}

// ---- ZIP ----

/**
 * Read the entries of a ZIP file held in memory (stored or deflated, no ZIP64, no encryption).
 * @param {Buffer} zip - archive bytes.
 * @param {number} maxBytes - limit on the sum of uncompressed sizes.
 * @returns {Map<string, Buffer>} entry path to content.
 * @throws {AdapterError} ASSETS_INVALID for a malformed archive, an unsupported method, or output above the limit.
 */
export function readZip(zip, maxBytes) {
  const invalid = message => new AdapterError('ASSETS_INVALID', `the GROBID asset archive is invalid: ${message}`)
  let end = -1
  for (let index = zip.length - 22; index >= Math.max(0, zip.length - 65_557); index -= 1) {
    if (zip.readUInt32LE(index) === 0x06054b50) { end = index; break }
  }
  if (end < 0) throw invalid('no end record')
  const count = zip.readUInt16LE(end + 10)
  let offset = zip.readUInt32LE(end + 16)
  const entries = new Map()
  let total = 0
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > zip.length || zip.readUInt32LE(offset) !== 0x02014b50) throw invalid('bad directory entry')
    const method = zip.readUInt16LE(offset + 10)
    const compressed = zip.readUInt32LE(offset + 20)
    const size = zip.readUInt32LE(offset + 24)
    const nameLength = zip.readUInt16LE(offset + 28)
    const extraLength = zip.readUInt16LE(offset + 30)
    const commentLength = zip.readUInt16LE(offset + 32)
    const local = zip.readUInt32LE(offset + 42)
    const name = zip.toString('utf8', offset + 46, offset + 46 + nameLength)
    offset += 46 + nameLength + extraLength + commentLength
    if (name.endsWith('/')) continue
    total += size
    if (total > maxBytes) throw invalid(`more than ${maxBytes} bytes`)
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw invalid('bad local header')
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    if (start + compressed > zip.length) throw invalid('truncated entry')
    const data = zip.subarray(start, start + compressed)
    if (method === 0) entries.set(name, Buffer.from(data))
    else if (method === 8) entries.set(name, inflateRawSync(data, { maxOutputLength: size + 1 }))
    else throw invalid(`compression method ${method}`)
  }
  return entries
}

// ---- GROBID service ----

async function waitUntilAlive(url, child, timeoutMs, stderr) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new AdapterError('ENGINE_FAILED', `GROBID exited during startup: ${stderr().trim().slice(-300)}`)
    try {
      if ((await fetch(`${url}/api/isalive`, { signal: AbortSignal.timeout(2000) })).ok) return
    } catch (error) {
      // The service has not bound its port yet; retry until the deadline.
      void error
    }
    await new Promise(next => setTimeout(next, 500))
  }
  throw new AdapterError('ENGINE_TIMEOUT', `GROBID did not become ready within ${timeoutMs} ms`)
}

/**
 * Start GROBID on loopback.
 * @param {object} options - parsed adapter options.
 * @returns {Promise<{ url: string, stop: () => Promise<void> }>} the service URL and its stop function.
 * @throws {AdapterError} ENGINE_FAILED or ENGINE_TIMEOUT when the service does not become ready.
 */
export async function startGrobid(options) {
  const properties = [
    `-Xmx${options.heapMiB}m`,
    `-Ddw.server.applicationConnectors[0].port=${options.port}`,
    `-Ddw.server.applicationConnectors[0].bindHost=127.0.0.1`,
    `-Ddw.server.adminConnectors[0].port=${options.adminPort}`,
    `-Ddw.server.adminConnectors[0].bindHost=127.0.0.1`,
  ]
  // GROBID writes uploads under grobid-home/tmp, which the layer links to this directory so the root file system can stay read-only.
  await mkdir(options.tempDir, { recursive: true })
  const child = spawn(join(options.home, 'grobid-service/bin/grobid-service'), [], {
    cwd: options.home,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      JAVA_HOME: options.javaHome,
      JAVA_OPTS: properties.join(' '),
      GROBID_SERVICE_OPTS: '--add-opens java.base/java.lang=ALL-UNNAMED --add-opens java.base/sun.nio.ch=ALL-UNNAMED --add-opens java.base/java.io=ALL-UNNAMED',
      LD_LIBRARY_PATH: 'grobid-home/lib/lin-64:grobid-home/lib/lin_arm-64',
    },
  })
  let tail = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (text) => { tail = `${tail}${text}`.slice(-2000) })
  const stop = async () => {
    if (child.exitCode !== null) return
    const closed = new Promise(done => child.once('close', done))
    child.kill('SIGTERM')
    const force = setTimeout(() => child.kill('SIGKILL'), 10_000)
    await closed
    clearTimeout(force)
  }
  const url = `http://127.0.0.1:${options.port}`
  try {
    await waitUntilAlive(url, child, options.startupTimeoutMs, () => tail)
  } catch (error) {
    await stop()
    throw error
  }
  return { url, stop }
}

async function requestAssets(url, pdf, options) {
  const form = new FormData()
  form.set('input', new Blob([pdf], { type: 'application/pdf' }), 'input.pdf')
  for (const [key, value] of [['consolidateHeader', '0'], ['consolidateCitations', '0'], ['consolidateFunders', '0'], ['includeRawCitations', '1']]) form.set(key, value)
  const response = await fetch(`${url}/api/processFulltextAssetDocument`, { method: 'POST', body: form, signal: AbortSignal.timeout(options.requestTimeoutMs) })
  if (!response.ok) {
    const body = (await response.text()).slice(0, 300)
    if (body.includes('NO_BLOCKS')) {
      throw new AdapterError('NO_TEXT_LAYER', 'The PDF has no text layer and GROBID runs no OCR; parse it with an engine that does OCR (docling, mineru, or olmocr) when one is installed.')
    }
    throw new AdapterError('ENGINE_FAILED', `GROBID answered ${response.status}: ${body}`)
  }
  return readZip(Buffer.from(await response.arrayBuffer()), options.maxAssetBytes)
}

// The service this process launched; SIGTERM stops it so the JVM never outlives the adapter.
let active

/**
 * Parse one PDF and write the docparse layout.
 * @param {object} options - parsed adapter options.
 * @returns {Promise<void>} settles after the files are written and GROBID, when launched here, has stopped.
 */
export async function run(options) {
  const pdf = await readFile(options.input)
  const service = options.grobidUrl === undefined ? await startGrobid(options) : { url: options.grobidUrl, stop: async () => {} }
  active = service
  let archive
  try {
    archive = await requestAssets(service.url, pdf, options)
  } finally {
    active = undefined
    await service.stop()
  }
  const tei = archive.get('tei.xml')
  if (tei === undefined) throw new AdapterError('ASSETS_INVALID', 'the GROBID asset archive holds no tei.xml')
  const assets = new Map([...archive].filter(([name]) => name !== 'tei.xml').map(([name, bytes]) => [basename(name), bytes]))
  const converted = convertTei(tei.toString('utf8'), assets)
  await writeFile(join(options.output, 'document.md'), converted.markdown)
  if (converted.tables.length > 0) await mkdir(join(options.output, 'tables'))
  for (const table of converted.tables) await writeFile(join(options.output, 'tables', table.name), table.csv)
  if (converted.figures.length > 0) await mkdir(join(options.output, 'figures'))
  for (const figure of converted.figures) await writeFile(join(options.output, 'figures', figure.name), figure.bytes)
  await writeFile(join(options.output, 'references.json'), `${JSON.stringify(converted.references, null, 2)}\n`)
}

/**
 * Entry point: run and report failures through error.json in the output directory.
 * @param {string[]} argv - arguments after the script name.
 * @returns {Promise<number>} the process exit code.
 */
export async function main(argv) {
  let options
  try {
    options = parseAdapterArgs(argv)
    await run(options)
    return 0
  } catch (error) {
    const known = error instanceof AdapterError
    const code = known ? error.code : 'ENGINE_FAILED'
    const message = known ? error.message : `GROBID adapter failed: ${error.code ?? error.name}`
    process.stderr.write(`${code}: ${message}\n`)
    if (options?.output !== undefined) await writeFile(join(options.output, 'error.json'), JSON.stringify({ code, message }))
    return 1
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.once('SIGTERM', () => { void (active?.stop() ?? Promise.resolve()).finally(() => process.exit(143)) })
  main(process.argv.slice(2)).then((code) => { process.exitCode = code })
}
