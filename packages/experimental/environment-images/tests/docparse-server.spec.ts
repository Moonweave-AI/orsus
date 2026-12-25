import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createParser,
  DocparseError,
  inspectOutput,
  loadConfig,
  MANIFEST_KIND,
  parseServerConfig,
  procGroupHasLiveProcess,
  resolveRequest,
  respond,
  roleOf,
  serve,
  toolsOf,
  type ServerConfig,
} from '../images/docparse/docparse-mcp-server.mjs'
import { parseParsedDocument, parseParsedManifest } from '../src/index.ts'

const FAKE = fileURLToPath(new URL('./support/fake-adapter.mjs', import.meta.url))
const SERVER = fileURLToPath(new URL('../images/docparse/docparse-mcp-server.mjs', import.meta.url))
const sha256 = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex')

let root: string
let workspace: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orsus-docparse-')))
  workspace = join(root, 'workspace')
  await mkdir(workspace)
})
afterEach(() => rm(root, { recursive: true, force: true }))

function rawConfig(mode: string, overrides: Record<string, unknown> = {}, extraArgs: string[] = []): Record<string, unknown> {
  return {
    version: 1,
    workspace,
    outputRoot: join(workspace, 'parsed'),
    maxInputBytes: 1_000_000,
    maxOutputFiles: 5,
    maxConcurrent: 1,
    killGraceMs: 200,
    defaultEngine: 'fake',
    engines: {
      fake: { version: '9.9.9', summary: 'a test engine.', argv: [process.execPath, FAKE, '--mode', mode, ...extraArgs], extensions: ['.pdf', '.txt'], timeoutMs: 5000 },
    },
    ...overrides,
  }
}

const configFor = (mode: string, overrides: Record<string, unknown> = {}, extraArgs: string[] = []): ServerConfig =>
  parseServerConfig(rawConfig(mode, overrides, extraArgs))

async function input(name = 'paper.txt', content = 'document text'): Promise<string> {
  const path = join(workspace, name)
  await writeFile(path, content)
  return path
}

const never = new AbortController().signal

async function failure(promise: Promise<unknown>): Promise<DocparseError> {
  const error = await promise.then(() => undefined, (reason: unknown) => reason)
  expect(error).toBeInstanceOf(DocparseError)
  return error as DocparseError
}

describe('parseServerConfig', () => {
  it('accepts a complete config', () => {
    const config = configFor('ok')
    expect(config.defaultEngine).toBe('fake')
    expect(config.engines.fake?.version).toBe('9.9.9')
  })

  it.each<[string, Record<string, unknown>, RegExp]>([
    ['unknown key', { surprise: 1 }, /unknown config key "surprise"/],
    ['wrong version', { version: 2 }, /version must be 1/],
    ['relative workspace', { workspace: 'ws' }, /workspace must be a normalized absolute path/],
    ['dotted output root', { outputRoot: '/ws/../x' }, /outputRoot must be a normalized absolute path/],
    ['trailing slash', { outputRoot: '/ws/parsed/' }, /outputRoot must be a normalized absolute path/],
    ['output root outside the workspace', { outputRoot: '/elsewhere/parsed' }, /outputRoot must be a directory inside workspace/],
    ['output root equal to the workspace', { outputRoot: 'WORKSPACE' }, /outputRoot must be a directory inside workspace/],
    ['zero limit', { maxInputBytes: 0 }, /maxInputBytes must be a positive integer/],
    ['fractional limit', { maxConcurrent: 1.5 }, /maxConcurrent must be a positive integer/],
    ['no engines', { engines: {} }, /at least one engine/],
    ['engines as a list', { engines: [] }, /at least one engine/],
    ['default engine not listed', { defaultEngine: 'other' }, /defaultEngine must name a listed engine/],
  ])('rejects %s', (_label, overrides, message) => {
    const patched = Object.fromEntries(Object.entries(overrides).map(([key, value]) => [key, value === 'WORKSPACE' ? workspace : value]))
    expect(() => parseServerConfig(rawConfig('ok', patched))).toThrow(message)
  })

  it('rejects a config that is not an object', () => {
    expect(() => parseServerConfig([])).toThrow(/must be a JSON object/)
    expect(() => parseServerConfig(null)).toThrow(/must be a JSON object/)
  })

  it.each<[string, unknown, RegExp]>([
    ['bad name', { 'Bad Name': {} }, /engine name "Bad Name"/],
    ['non-object engine', { fake: [] }, /engine fake must be an object/],
    ['unknown engine key', { fake: { extra: 1 } }, /unknown key "extra"/],
    ['missing version', { fake: { summary: 's', argv: ['x'], extensions: ['.pdf'], timeoutMs: 1 } }, /version must name the pinned upstream version/],
    ['missing summary', { fake: { version: '1', argv: ['x'], extensions: ['.pdf'], timeoutMs: 1 } }, /summary must describe/],
    ['empty argv', { fake: { version: '1', summary: 's', argv: [], extensions: ['.pdf'], timeoutMs: 1 } }, /argv must be a non-empty list/],
    ['blank argv entry', { fake: { version: '1', summary: 's', argv: [''], extensions: ['.pdf'], timeoutMs: 1 } }, /argv must be a non-empty list/],
    ['uppercase extension', { fake: { version: '1', summary: 's', argv: ['x'], extensions: ['.PDF'], timeoutMs: 1 } }, /extensions must list lowercase/],
    ['no extensions', { fake: { version: '1', summary: 's', argv: ['x'], extensions: [], timeoutMs: 1 } }, /extensions must list lowercase/],
    ['bad timeout', { fake: { version: '1', summary: 's', argv: ['x'], extensions: ['.pdf'], timeoutMs: -1 } }, /timeoutMs must be a positive integer/],
  ])('rejects an engine with %s', (_label, engines, message) => {
    expect(() => parseServerConfig(rawConfig('ok', { engines, defaultEngine: Object.keys(engines as object)[0] }))).toThrow(message)
  })
})

describe('resolveRequest', () => {
  it('applies the configured default engine and keeps an explicit one', () => {
    const config = configFor('ok', { engines: { ...(rawConfig('ok').engines as object), second: { version: '1', summary: 's', argv: ['x'], extensions: ['.pdf'], timeoutMs: 1 } } })
    expect(resolveRequest(config, { path: '/workspace/a.pdf' })).toEqual({ engine: 'fake', path: '/workspace/a.pdf' })
    expect(resolveRequest(config, { path: '/workspace/a.pdf', engine: 'second' }).engine).toBe('second')
  })

  it('refuses a relative path, a missing path, and an unknown engine', () => {
    const config = configFor('ok')
    expect(() => resolveRequest(config, { path: 'a.pdf' })).toThrow(/absolute path/)
    expect(() => resolveRequest(config, {})).toThrow(/absolute path/)
    expect(() => resolveRequest(config, { path: '/w/a.pdf', engine: 'nope' })).toThrow(/one of: fake/)
    expect(() => resolveRequest(config, { path: '/w/a.pdf', engine: 3 })).toThrow(/one of: fake/)
  })
})

describe('parse_document', () => {
  it('parses the copied bytes, hashes them, and publishes an immutable run', async () => {
    const path = await input('paper.txt', 'document text')
    const result = await createParser(configFor('ok')).parse({ path }, never)
    const hash = sha256('document text')
    const directory = result.output.dir
    expect(dirname(directory)).toBe(join(workspace, 'parsed', hash, 'fake'))
    expect(basename(directory)).toMatch(/^[0-9a-f-]{36}$/)
    expect(result).toEqual({
      kind: MANIFEST_KIND,
      version: 1,
      engine: 'fake',
      engineVersion: '9.9.9',
      input: { path, name: 'paper.txt', sha256: hash, bytes: 13 },
      output: { dir: directory, markdown: join(directory, 'document.md'), manifest: join(directory, 'manifest.json'), figures: 1, tables: 1, references: 2, citations: 1 },
    })
    expect(await readFile(join(directory, 'document.md'), 'utf8')).toContain('Input: document text')
    expect((await readdir(directory)).sort()).toEqual(['document.md', 'figures', 'manifest.json', 'references.json', 'tables'])
    const manifest = parseParsedManifest(await readFile(join(directory, 'manifest.json'), 'utf8'))
    expect(manifest.input.sha256).toBe(hash)
    expect(manifest.files.map(file => [file.path, file.role])).toEqual([
      ['document.md', 'markdown'],
      ['figures/figure-0001.png', 'figure'],
      ['references.json', 'references'],
      ['tables/table-0001.csv', 'table'],
    ])
    const markdown = manifest.files.find(file => file.role === 'markdown')
    expect(markdown?.sha256).toBe(sha256(await readFile(join(directory, 'document.md'))))
    expect(parseParsedDocument(JSON.stringify(result)).output.figures).toBe(1)
  })

  it('keeps nothing but the output directory: no work directory and no input copy remain', async () => {
    await createParser(configFor('ok')).parse({ path: await input() }, never)
    expect((await readdir(join(workspace, 'parsed'))).sort()).toEqual([sha256('document text')])
  })

  it('leaves references and citations null for an engine that writes no references.json', async () => {
    const result = await createParser(configFor('minimal')).parse({ path: await input() }, never)
    expect(result.output).toMatchObject({ figures: 0, tables: 0, references: null, citations: null })
  })

  it('keeps the first published paths and bytes after a successful reparse', async () => {
    let parsedAt = '2026-12-05T10:00:00.000Z'
    const parser = createParser(configFor('ok'), () => new Date(parsedAt))
    const path = await input()
    const first = await parser.parse({ path }, never)
    const firstManifest = await readFile(first.output.manifest, 'utf8')
    const firstMarkdown = await readFile(first.output.markdown, 'utf8')
    parsedAt = '2026-12-05T10:01:00.000Z'
    const second = await parser.parse({ path }, never)
    expect(second.output.dir).not.toBe(first.output.dir)
    expect(await readFile(first.output.manifest, 'utf8')).toBe(firstManifest)
    expect(await readFile(first.output.markdown, 'utf8')).toBe(firstMarkdown)
    expect(parseParsedManifest(firstManifest).parsedAt).toBe('2026-12-05T10:00:00.000Z')
    expect(parseParsedManifest(await readFile(second.output.manifest, 'utf8')).parsedAt).toBe(parsedAt)
  })

  it('preserves the previous result when publication fails', async () => {
    const config = configFor('ok')
    const path = await input()
    const first = await createParser(config).parse({ path }, never)
    const previous = await readFile(first.output.manifest, 'utf8')
    const parser = createParser(config, () => {
      const work = readdirSync(config.outputRoot).find(entry => entry.startsWith('.work-'))!
      const target = join(dirname(first.output.dir), work.slice('.work-'.length))
      mkdirSync(target)
      writeFileSync(join(target, 'occupied'), 'occupied')
      return new Date('2026-12-05T10:00:00.000Z')
    })

    await expect(parser.parse({ path }, never)).rejects.toMatchObject({ code: expect.stringMatching(/^(EEXIST|ENOTEMPTY)$/) as string })
    expect(await readFile(first.output.manifest, 'utf8')).toBe(previous)
  })

  it('removes an error.json the engine left beside a successful result', async () => {
    const result = await createParser(configFor('leftover-error')).parse({ path: await input() }, never)
    expect(await readdir(result.output.dir)).not.toContain('error.json')
  })

  it('resolves a symbolic link inside the workspace to its target and records the requested path', async () => {
    const target = await input('real.txt')
    const link = join(workspace, 'link.txt')
    await symlink(target, link)
    const result = await createParser(configFor('minimal')).parse({ path: link }, never)
    expect(result.input).toMatchObject({ path: link, name: 'real.txt' })
  })

  describe('input checks', () => {
    it('refuses a missing file', async () => {
      expect((await failure(createParser(configFor('ok')).parse({ path: join(workspace, 'gone.txt') }, never))).code).toBe('INPUT_NOT_FOUND')
    })

    it('rethrows an unexpected filesystem error', async () => {
      const error = await createParser(configFor('ok')).parse({ path: `${join(workspace, 'x')}\0` }, never).then(() => undefined, (reason: unknown) => reason)
      expect(error).toBeInstanceOf(Error)
      expect(error).not.toBeInstanceOf(DocparseError)
    })

    it('refuses a file outside the workspace, including through a symbolic link', async () => {
      const outside = join(root, 'outside.txt')
      await writeFile(outside, 'secret')
      const parser = createParser(configFor('ok'))
      expect((await failure(parser.parse({ path: outside }, never))).code).toBe('INPUT_OUTSIDE_WORKSPACE')
      const link = join(workspace, 'escape.txt')
      await symlink(outside, link)
      expect((await failure(parser.parse({ path: link }, never))).code).toBe('INPUT_OUTSIDE_WORKSPACE')
    })

    it('refuses a directory, an oversized file, and an unsupported extension', async () => {
      const parser = createParser(configFor('ok', { maxInputBytes: 10 }))
      await mkdir(join(workspace, 'dir.txt'))
      expect((await failure(parser.parse({ path: join(workspace, 'dir.txt') }, never))).code).toBe('INPUT_INVALID')
      expect((await failure(parser.parse({ path: await input('big.txt', 'x'.repeat(11)) }, never))).code).toBe('INPUT_TOO_LARGE')
      const error = await failure(parser.parse({ path: await input('page.docx', 'x') }, never))
      expect(error.code).toBe('INPUT_UNSUPPORTED')
      expect(error.message).toContain('.pdf, .txt')
    })

    it('stops copying when the file grows past the limit after the size check', async () => {
      const path = await input('grow.txt', 'x'.repeat(8))
      const parser = createParser(configFor('ok', { maxInputBytes: 20 }))
      const pending = parser.parse({ path }, never).then(() => 'parsed', (reason: unknown) => reason)
      await writeFile(path, 'y'.repeat(40))
      const outcome = await pending
      expect(outcome === 'parsed' || (outcome instanceof DocparseError && outcome.code === 'INPUT_TOO_LARGE')).toBe(true)
    })
  })

  describe('engine failures', () => {
    it.each([
      ['no-text', 'NO_TEXT_LAYER', 'The page has no text layer. Use an engine that supports OCR.'],
      ['bad-code', 'ENGINE_FAILED', 'engine fake failed. Check the parser deployment or try another engine.'],
      ['no-message', 'ENGINE_FAILED', 'engine fake failed. Check the parser deployment or try another engine.'],
      ['crash', 'ENGINE_FAILED', 'engine fake failed. Check the parser deployment or try another engine.'],
    ])('reports only the public code and message for %s', async (mode, code, message) => {
      const config = configFor(mode)
      const path = await input()
      const response = await respond(config, createParser(config), {
        id: 1, method: 'tools/call', params: { name: 'parse_document', arguments: { path } },
      }, never)
      expect(response).toMatchObject({
        result: { isError: true, content: [{ type: 'text', text: `${code}: ${message}` }] },
      })
      expect(JSON.stringify(response)).not.toMatch(/secret|\/private\/host/)
    })

    it('reports an adapter that cannot start without its path', async () => {
      const config = configFor('ok', { engines: { fake: { version: '1', summary: 's', argv: [join(root, 'missing-binary')], extensions: ['.txt'], timeoutMs: 1000 } } })
      const error = await failure(createParser(config).parse({ path: await input() }, never))
      expect(error).toMatchObject({ code: 'ENGINE_FAILED', message: 'engine fake could not start' })
    })

    it('kills an adapter that exceeds its timeout, forcefully when it ignores SIGTERM', async () => {
      const log = join(root, 'log.txt')
      const engines = (mode: string) => ({ fake: { version: '1', summary: 's', argv: [process.execPath, FAKE, '--mode', mode, '--log', log], extensions: ['.txt'], timeoutMs: 400 } })
      const slow = await failure(createParser(configFor('ok', { engines: engines('sleep') })).parse({ path: await input() }, never))
      expect(slow).toMatchObject({ code: 'ENGINE_TIMEOUT', message: 'engine fake did not finish within 400 ms' })
      const stubborn = await failure(createParser(configFor('ok', { engines: engines('ignore-term') })).parse({ path: await input() }, never))
      expect(stubborn.code).toBe('ENGINE_TIMEOUT')
    })

    it.skipIf(process.platform === 'win32')('cancels a stubborn descendant after its adapter has exited', async () => {
      const log = join(root, 'descendant.txt')
      const parser = createParser(configFor('stubborn-descendant', { killGraceMs: 500 }, ['--log', log]))
      const controller = new AbortController()
      const pending = failure(parser.parse({ path: await input() }, controller.signal))
      let pid: number | undefined
      try {
        await vi.waitFor(async () => {
          pid = Number((await readFile(log, 'utf8')).split('\n')[0])
          expect(pid).toBeGreaterThan(1)
        })
        controller.abort()
        expect((await pending).code).toBe('ENGINE_ABORTED')
        expect(await readFile(log, 'utf8')).toContain('term\n')
        await vi.waitFor(async () => {
          try {
            process.kill(pid!, 0)
          } catch (error) {
            expect(error).toMatchObject({ code: 'ESRCH' })
            return
          }
          // Linux can retain an exited orphan as a zombie until PID 1 reaps it.
          if (process.platform === 'linux') {
            const state = await readFile(`/proc/${pid}/stat`, 'utf8')
            expect(state.slice(state.lastIndexOf(')') + 2).split(' ')[0]).toBe('Z')
          } else {
            throw new Error('the engine descendant is still running')
          }
        })
      } finally {
        controller.abort()
        await pending
        if (pid !== undefined && pid > 1) {
          try {
            process.kill(pid, 'SIGKILL')
          } catch (error) {
            expect(error).toMatchObject({ code: 'ESRCH' })
          }
        }
      }
    })

    it('cancels a running adapter and one that was already cancelled', async () => {
      const log = join(root, 'log.txt')
      const config = configFor('sleep', {}, ['--log', log])
      const controller = new AbortController()
      const pending = createParser(config).parse({ path: await input() }, controller.signal)
      for (let wait = 0; wait < 100 && !(await readFile(log, 'utf8').catch(() => '')).includes('started'); wait += 1) await new Promise(next => setTimeout(next, 50))
      controller.abort()
      expect((await failure(pending)).code).toBe('ENGINE_ABORTED')
      const aborted = AbortSignal.abort()
      expect((await failure(createParser(config).parse({ path: await input() }, aborted))).code).toBe('ENGINE_ABORTED')
    })

    it('ignores unreaped zombies in procfs while still detecting live process-group members', async () => {
      const proc = join(root, 'proc')
      await mkdir(join(proc, '100'), { recursive: true })
      await mkdir(join(proc, '101'), { recursive: true })
      await mkdir(join(proc, 'not-a-pid'), { recursive: true })
      await writeFile(join(proc, '100', 'stat'), '100 (pdfalto_server) Z 1 26 26 0 -1 0\n')
      await writeFile(join(proc, '101', 'stat'), '101 (other) S 1 99 99 0 -1 0\n')
      expect(await procGroupHasLiveProcess(26, proc)).toBe(false)

      await mkdir(join(proc, '102'), { recursive: true })
      await writeFile(join(proc, '102', 'stat'), '102 (worker (1)) S 1 26 26 0 -1 0\n')
      expect(await procGroupHasLiveProcess(26, proc)).toBe(true)

      expect(await procGroupHasLiveProcess(26, join(root, 'missing-proc'))).toBeUndefined()
    })
  })

  describe('output layout', () => {
    it.each<[string, RegExp]>([
      ['unexpected-file', /does not allow/],
      ['nested-file', /does not allow/],
      ['bad-figure-extension', /does not allow/],
      ['bad-table-name', /does not allow/],
      ['symlink', /symbolic link/],
      ['empty-markdown', /wrote no document\.md/],
      ['no-markdown', /wrote no document\.md/],
      ['bad-references', /references\.json must hold/],
      ['many-files', /more than 5 files/],
    ])('rejects the %s output', async (mode, message) => {
      const error = await failure(createParser(configFor(mode)).parse({ path: await input() }, never))
      expect(error.code).toBe('LAYOUT_INVALID')
      expect(error.message).toMatch(message)
    })

    it('names the role of every allowed path and none for others', () => {
      expect(roleOf('document.md')).toBe('markdown')
      expect(roleOf('references.json')).toBe('references')
      expect(roleOf('figures/a-1.PNG')).toBe('figure')
      expect(roleOf('tables/table-0012.csv')).toBe('table')
      expect(roleOf('manifest.json')).toBeUndefined()
      expect(roleOf('tables/table-12.csv')).toBeUndefined()
      expect(roleOf('figures/.hidden.png')).toBeUndefined()
    })

    it('counts the files of a directory it inspects directly', async () => {
      const directory = join(root, 'direct')
      await mkdir(directory)
      await writeFile(join(directory, 'document.md'), 'x')
      await writeFile(join(directory, 'error.json'), '{}')
      const { files, counts } = await inspectOutput(directory, 5)
      expect(files.map(file => file.path)).toEqual(['document.md'])
      expect(counts).toEqual({ figures: 0, tables: 0, references: null, citations: null })
    })
  })

  it('runs at most maxConcurrent adapters at a time', async () => {
    const log = join(root, 'serial.txt')
    const parser = createParser(configFor('serial', {}, ['--log', log]))
    await Promise.all([parser.parse({ path: await input('a.txt', 'a') }, never), parser.parse({ path: await input('b.txt', 'b') }, never), parser.parse({ path: await input('c.txt', 'c') }, never)])
    const events = (await readFile(log, 'utf8')).trim().split('\n').map(line => line.split(' ')[0])
    expect(events).toEqual(['start', 'end', 'start', 'end', 'start', 'end'])
  })

  it('queues before making an input copy and cancels a queued request', async () => {
    const log = join(root, 'wait.txt')
    const config = configFor('sleep', {}, ['--log', log])
    const parser = createParser(config)
    const running = new AbortController()
    const first = failure(parser.parse({ path: await input('a.txt', 'a') }, running.signal))
    const waiting = new AbortController()
    const observedWait = vi.spyOn(waiting.signal, 'addEventListener')
    let second: Promise<DocparseError> | undefined
    try {
      await vi.waitFor(async () => { expect(await readFile(log, 'utf8')).toContain('started') })
      second = failure(parser.parse({ path: await input('b.txt', 'b') }, waiting.signal))
      await vi.waitFor(() => { expect(observedWait).toHaveBeenCalledOnce() })
      expect(await readdir(config.outputRoot)).toHaveLength(1)
      waiting.abort()
      expect((await second).code).toBe('ENGINE_ABORTED')
    } finally {
      waiting.abort()
      running.abort()
      await Promise.all([first, second])
    }
    expect((await first).code).toBe('ENGINE_ABORTED')
  })

  it('cancels a same-document waiter before the active run finishes', async () => {
    const log = join(root, 'same-wait.txt')
    const config = configFor('sleep', { maxConcurrent: 2 }, ['--log', log])
    const parser = createParser(config)
    const path = await input()
    const running = new AbortController()
    const waiting = new AbortController()
    const first = failure(parser.parse({ path }, running.signal))
    let second: Promise<DocparseError> | undefined
    let cancelled: string | undefined
    try {
      await vi.waitFor(async () => { expect(await readFile(log, 'utf8')).toContain('started') })
      const [active] = await readdir(config.outputRoot)
      second = failure(parser.parse({ path }, waiting.signal))
      void second.then((error) => { cancelled = error.code })
      await vi.waitFor(async () => {
        const queued = (await readdir(config.outputRoot)).find(entry => entry !== active)
        expect(queued).toBeDefined()
        expect(await readFile(join(config.outputRoot, queued!, 'input.txt'), 'utf8')).toBe('document text')
      })
      waiting.abort()
      await vi.waitFor(() => { expect(cancelled).toBe('ENGINE_ABORTED') })
      expect(await readdir(config.outputRoot)).toHaveLength(1)
    } finally {
      waiting.abort()
      running.abort()
      await Promise.all([first, second])
    }
  })

  it('serializes two requests for the same document and engine', async () => {
    const log = join(root, 'same.txt')
    const parser = createParser(configFor('serial', { maxConcurrent: 4 }, ['--log', log]))
    const path = await input()
    await Promise.all([parser.parse({ path }, never), parser.parse({ path }, never)])
    expect((await readFile(log, 'utf8')).trim().split('\n').map(line => line.split(' ')[0])).toEqual(['start', 'end', 'start', 'end'])
  })
})

describe('MCP messages', () => {
  const parser = { parse: () => Promise.reject(new DocparseError('INPUT_NOT_FOUND', 'the document does not exist')) }

  it('answers server/discover with the pinned revision and no session handshake', async () => {
    const reply = await respond(configFor('ok'), parser, { id: 1, method: 'server/discover' }, never)
    expect(reply).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: { tools: {} }, serverInfo: { name: 'docparse', version: '1.0.0' } },
    })
  })

  it('lists one tool whose description names the engines, the layout, and the default', () => {
    const [tool] = toolsOf(configFor('ok'))
    expect(tool).toMatchObject({ name: 'parse_document' })
    const description = (tool as { description: string }).description
    expect(description).toContain(`${join(workspace, 'parsed')}/<sha256>/<engine>/<run>/`)
    expect(description).toContain('fake (.pdf .txt): a test engine.')
    expect(description).toContain('Default engine: fake.')
    expect(JSON.stringify(tool)).toContain('"enum":["fake"]')
  })

  it('serves tools/list as a complete, uncached result', async () => {
    const reply = await respond(configFor('ok'), parser, { id: 2, method: 'tools/list' }, never) as { result: Record<string, unknown> }
    expect(reply.result).toMatchObject({ resultType: 'complete', ttlMs: 0, cacheScope: 'public' })
  })

  it('reports a DocparseError as an error result and rethrows anything else', async () => {
    const reply = await respond(configFor('ok'), parser, { id: 3, method: 'tools/call', params: { name: 'parse_document', arguments: { path: '/x' } } }, never)
    expect(reply).toEqual({ jsonrpc: '2.0', id: 3, result: { resultType: 'complete', isError: true, content: [{ type: 'text', text: 'INPUT_NOT_FOUND: the document does not exist' }] } })
    const broken = { parse: () => Promise.reject(new TypeError('boom')) }
    await expect(respond(configFor('ok'), broken, { id: 4, method: 'tools/call', params: { name: 'parse_document' } }, never)).rejects.toThrow('boom')
  })

  it('parses without arguments as an invalid request', async () => {
    const real = createParser(configFor('ok'))
    const reply = await respond(configFor('ok'), real, { id: 5, method: 'tools/call', params: { name: 'parse_document' } }, never) as { result: { isError: boolean; content: { text: string }[] } }
    expect(reply.result.isError).toBe(true)
    expect(reply.result.content[0]?.text).toMatch(/^INPUT_INVALID:/)
  })

  it('answers an unknown tool and an unknown method with JSON-RPC errors', async () => {
    expect(await respond(configFor('ok'), parser, { id: 6, method: 'tools/call', params: { name: 'other' } }, never)).toMatchObject({ error: { code: -32602, message: 'unknown tool other' } })
    expect(await respond(configFor('ok'), parser, { id: 7, method: 'resources/list' }, never)).toMatchObject({ error: { code: -32601 } })
    expect(await respond(configFor('ok'), parser, { id: 8, method: 'tools/call' }, never)).toMatchObject({ error: { code: -32602, message: 'unknown tool undefined' } })
  })
})

describe('serve', () => {
  /** Send the lines, wait for `expected` replies, then close the input as a client that is done would. */
  async function session(
    mode: string,
    lines: (string | object)[],
    expected: number,
    extraArgs: string[] = [],
  ): Promise<{ replies: Record<string, unknown>[] }> {
    const input = new PassThrough()
    const output = new PassThrough()
    const replies: Record<string, unknown>[] = []
    let buffered = ''
    output.on('data', (chunk: Buffer) => {
      buffered += chunk.toString()
      for (let newline = buffered.indexOf('\n'); newline >= 0; newline = buffered.indexOf('\n')) {
        replies.push(JSON.parse(buffered.slice(0, newline)) as Record<string, unknown>)
        buffered = buffered.slice(newline + 1)
      }
    })
    const done = serve(configFor(mode, {}, extraArgs), { input, output })
    for (const line of lines) input.write(`${typeof line === 'string' ? line : JSON.stringify(line)}\n`)
    for (let wait = 0; wait < 200 && replies.length < expected; wait += 1) await new Promise(next => setTimeout(next, 25))
    input.end()
    await done
    return { replies }
  }

  it('answers requests, ignores notifications, blank lines and malformed lines, and reports an internal failure', async () => {
    const path = await input()
    const { replies } = await session('minimal', [
      '',
      'not json',
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 1, method: 'server/discover' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'parse_document', arguments: { path } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'parse_document', arguments: { path: `${path}\0` } } },
    ], 3)
    expect(replies.map(reply => reply.id).sort()).toEqual([1, 2, 3])
    const parsed = replies.find(reply => reply.id === 2) as { result: { content: { text: string }[] } }
    expect(parseParsedDocument(parsed.result.content[0]?.text ?? '').engine).toBe('fake')
    expect(replies.find(reply => reply.id === 3)).toMatchObject({ error: { code: -32603, message: 'internal error: TypeError' } })
  })

  it('cancels a request on notifications/cancelled and every request when the input ends', async () => {
    const log = join(root, 'serve-sleep.txt')
    const path = await input()
    const call = (id: number) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'parse_document', arguments: { path } } })
    const input1 = new PassThrough()
    const output = new PassThrough()
    const text: string[] = []
    output.on('data', (chunk: Buffer) => text.push(chunk.toString()))
    const done = serve(configFor('sleep', {}, ['--log', log]), { input: input1, output })
    input1.write(`${JSON.stringify(call(1))}\n`)
    for (let wait = 0; wait < 100 && !(await readFile(log, 'utf8').catch(() => '')).includes('started'); wait += 1) await new Promise(next => setTimeout(next, 50))
    input1.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } })}\n`)
    input1.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 99 } })}\n`)
    input1.end()
    await done
    expect(text.join('')).toContain('ENGINE_ABORTED')

    const second = new PassThrough()
    const out2 = new PassThrough()
    const chunks: string[] = []
    out2.on('data', (chunk: Buffer) => chunks.push(chunk.toString()))
    const finished = serve(configFor('sleep', {}, ['--log', log]), { input: second, output: out2 })
    second.write(`${JSON.stringify(call(7))}\n`)
    for (let wait = 0; wait < 100 && (await readFile(log, 'utf8')).split('started').length < 3; wait += 1) await new Promise(next => setTimeout(next, 50))
    second.end()
    await finished
    expect(chunks.join('')).toContain('ENGINE_ABORTED')
  })
})

describe('process entry', () => {
  function run(args: string[]): Promise<{ code: number | null; stderr: string; stdout: string }> {
    return new Promise((done) => {
      const child = spawn(process.execPath, [SERVER, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
      let stderr = ''
      let stdout = ''
      child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
      child.on('close', (code) => { done({ code, stderr, stdout }) })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover' })}\n`)
      child.stdin.end()
    })
  }

  it('fails loudly without --config, with an unreadable file, and with an invalid config', async () => {
    expect(await run([])).toMatchObject({ code: 1, stderr: expect.stringContaining('usage: docparse-mcp-server.mjs --config <file>') as string })
    expect(await run(['--config', join(root, 'missing.json')])).toMatchObject({ code: 1, stderr: expect.stringContaining('CONFIG_INVALID: cannot read the config file: ENOENT') as string })
    const bad = join(root, 'bad.json')
    await writeFile(bad, '{')
    expect(await run(['--config', bad])).toMatchObject({ code: 1, stderr: expect.stringContaining('cannot read the config file: invalid JSON') as string })
    await writeFile(bad, JSON.stringify({ version: 1 }))
    expect(await run(['--config', bad])).toMatchObject({ code: 1, stderr: expect.stringContaining('CONFIG_INVALID') as string })
  })

  it('serves discover over the process streams until stdin closes', async () => {
    const path = join(root, 'config.json')
    await writeFile(path, JSON.stringify(rawConfig('ok')))
    const result = await run(['--config', path])
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ id: 1, result: { serverInfo: { name: 'docparse' } } })
    expect((await loadConfig(['--config', path])).defaultEngine).toBe('fake')
  })

  it('completes the MCP 2026-07-28 handshake with the SDK client and calls the tool', async () => {
    const config = join(root, 'config.json')
    await writeFile(config, JSON.stringify(rawConfig('ok')))
    const path = await input('sdk.txt', 'sdk document')
    const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } })
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER, '--config', config] }))
    try {
      expect(client.getProtocolEra()).toBe('modern')
      expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['parse_document'])
      const result = await client.callTool({ name: 'parse_document', arguments: { path } })
      expect(result.isError).toBeFalsy()
      const content = result.content as { type: string; text: string }[]
      expect(parseParsedDocument(content[0]?.text ?? '').input.sha256).toBe(sha256('sdk document'))
      const refused = await client.callTool({ name: 'parse_document', arguments: { path: join(root, 'nope.txt') } })
      expect(refused.isError).toBe(true)
    } finally {
      await client.close()
    }
  })
})
