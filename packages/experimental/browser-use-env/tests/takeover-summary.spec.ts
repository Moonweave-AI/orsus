/** Takeover summary rendering, redaction, bounds, and the recorder that collects it. */
import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import { FsTargetKey, FsVersion, type FileSystem, type FsDirEntry, type FsTarget } from '@moonweaveai/cantilune-fs'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import { Config } from '../src/config.ts'
import type { BrowserProbe, CookieFact } from '../src/takeover-probe.ts'
import {
  isTakeoverSummarySeam, redactUrl, renderTakeoverSummary, TakeoverRecorder, type TakeoverFacts, type TakeoverRecorderDeps,
} from '../src/takeover-summary.ts'

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

const config = Config({})
const LIMITS = {
  summaryMaxChars: config.summaryMaxChars, summaryMaxUrls: 3, summaryMaxCookieDomains: 2, summaryMaxNamesPerDomain: 2, summaryMaxFiles: 3,
  summaryMaxScanEntries: 100, summaryScanDepth: 3, summaryIgnoredDirectories: ['.git'],
}
const cookie = (name: string, domain: string, digest = 'd1', path = '/'): CookieFact => ({ name, domain, digest, path })
const listing = (files: Record<string, string>, truncated = false) => ({ files: new Map(Object.entries(files)), truncated })
const NO_FILES = listing({})

describe('isTakeoverSummarySeam', () => {
  it('accepts a service with both registration methods and rejects anything else', () => {
    expect(isTakeoverSummarySeam({ registerSummarizer: () => () => {}, onStart: () => () => {} })).toBe(true)
    for (const value of [undefined, null, 'x', {}, { registerSummarizer: () => {} }, { onStart: () => {} }, { registerSummarizer: 1, onStart: () => {} }]) {
      expect(isTakeoverSummarySeam(value)).toBe(false)
    }
  })
})

describe('redactUrl', () => {
  it('drops credentials in short, encoded, and long URL paths', () => {
    expect(redactUrl('https://user:pw@Example.com:8443/login/123456?token=abc#frag')).toBe('https://example.com:8443')
    expect(redactUrl('https://a.test/reset/a%0Ab/done')).toBe('https://a.test')
    expect(redactUrl(`https://a.test/reset/${'A1b2'.repeat(8)}/done`)).toBe('https://a.test')
  })

  it('reports nothing for non-http addresses and text that is not an address', () => {
    for (const raw of ['about:blank', 'chrome://settings', 'file:///etc/passwd', 'not a url', '']) expect(redactUrl(raw)).toBeUndefined()
  })
})

describe('renderTakeoverSummary', () => {
  it('names pages, cookie names by domain, and files, and never a cookie value', () => {
    const text = renderTakeoverSummary({
      urls: ['https://a.test/login?x=1', 'https://a.test/login?y=2', 'https://a.test/home', 'about:blank'],
      cookiesBefore: [cookie('kept', 'a.test'), cookie('rotated', 'a.test', 'old')],
      cookiesAfter: [cookie('kept', 'a.test'), cookie('rotated', 'a.test', 'new'), cookie('sid', '.A.test'), cookie('csrf', 'b.test')],
      files: { before: listing({ keep: '1', edit: '1', gone: '1' }), after: listing({ keep: '1', edit: '2', made: '1' }) },
    }, LIMITS)
    expect(text).toBe([
      'Browser takeover summary (cookie values are never shown).',
      'Page origins visited (1): https://a.test',
      'Cookies set by domain (2): a.test: rotated, sid, b.test: csrf',
      'Workspace files touched (3): created made, changed edit, removed gone',
    ].join('\n'))
  })

  it('reports empty observations and a workspace that was not recorded', () => {
    const text = renderTakeoverSummary({ urls: [], cookiesBefore: [], cookiesAfter: [], files: undefined }, LIMITS)
    expect(text).toContain('Pages visited: none recorded.')
    expect(text).toContain('Cookies set: none.')
    expect(text).toContain('Workspace files touched: unknown.')
    const files = { before: NO_FILES, after: listing({}, true) }
    const quiet = renderTakeoverSummary({ urls: [], cookiesBefore: [], cookiesAfter: [], files }, LIMITS)
    expect(quiet).toContain('Workspace files touched: unknown.')
  })

  it('bounds every list with a count of what it left out and the whole text by characters', () => {
    const urls = ['a', 'b', 'c', 'd', 'e'].map(name => `https://${name}.test/`)
    const cookies = ['a', 'b', 'c', 'd'].flatMap(domain => ['n1', 'n2', 'n3'].map(name => cookie(name, `${domain}.test`)))
    const files = listing(Object.fromEntries(['f1', 'f2', 'f3', 'f4', 'f5'].map(name => [name, '1'])))
    const text = renderTakeoverSummary({ urls, cookiesBefore: [], cookiesAfter: cookies, files: { before: NO_FILES, after: files } },
      LIMITS)
    expect(text).toContain('https://c.test (+2 more)')
    expect(text).toContain('a.test: n1, n2 (+1 more), b.test: n1, n2 (+1 more) (+2 more)')
    expect(text).toContain('created f3 (+2 more)')
    const cut = renderTakeoverSummary(
      { urls, cookiesBefore: [], cookiesAfter: cookies, files: undefined }, { ...LIMITS, summaryMaxChars: 200 },
    )
    expect(cut).toHaveLength(200)
    expect(cut.endsWith('...')).toBe(true)
  })

  it('keeps control characters and long names out of cookie and file text', () => {
    const text = renderTakeoverSummary({
      urls: [], cookiesBefore: [], cookiesAfter: [cookie(`a\nb${'n'.repeat(100)}`, 'x.test')],
      files: { before: NO_FILES, after: listing({ 'dir/line\nbreak': '1' }) },
    }, LIMITS)
    expect(text).not.toMatch(/a\nb/u)
    expect(text).toContain('a?b')
    expect(text).toContain('created dir/line?break')
  })
})

const SESSION = brandString<SessionId>('s1')
const takeover: TakeoverFacts = { id: 't1', sessionId: SESSION, environmentId: brandString<EnvironmentId>('env-a'), surface: 'browser' }

function treeFs(tree: Record<string, string[]>): FileSystem {
  const target = (path: string): FsTarget => ({ targetKey: FsTargetKey(path), displayPath: path })
  return fakeOf<FileSystem>({
    resolve: (path: string) => Promise.resolve(target(path)),
    listDir: (at: FsTarget): Promise<FsDirEntry[]> => Promise.resolve((tree[at.displayPath] ?? []).map(name => ({
      name, type: 'file', target: target(`${at.displayPath}/${name}`), version: FsVersion('v1'), size: 1,
    }))),
  })
}

interface Rig {
  readonly recorder: TakeoverRecorder
  readonly probe: { closed: number } & { -readonly [K in keyof BrowserProbe]: BrowserProbe[K] }
  readonly warn: ReturnType<typeof vi.fn>
  /** Replaces the workspace tree the filesystem double lists. */
  tree: Record<string, string[]>
  /** Cookie reads in order; the last one repeats. */
  cookies: CookieFact[][]
  /** Page addresses the probe reports. */
  urls: string[]
  deps: { -readonly [K in keyof TakeoverRecorderDeps]: TakeoverRecorderDeps[K] }
}

function rig(options: { probeFails?: boolean; fs?: boolean; known?: boolean } = {}): Rig {
  const agent = fakeOf<Agent>({ id: SESSION })
  const warn = vi.fn()
  const live = { tree: { '/work': ['a.txt'] } as Record<string, string[]>, cookies: [[]] as CookieFact[][], urls: [] as string[] }
  const probe: Rig['probe'] = {
    closed: 0,
    visited: () => live.urls,
    cookies: () => Promise.resolve(live.cookies.length > 1 ? live.cookies.shift() ?? [] : live.cookies[0] ?? []),
    close: () => { probe.closed += 1; return Promise.resolve() },
  }
  const binding = { data: { environmentId: takeover.environmentId, isolation: 'container' as const, workspacePath: '/work' } }
  const deps: Rig['deps'] = {
    agents: { get: id => options.known === false ? undefined : id === SESSION ? agent : undefined },
    bindings: {
      current: () => binding,
      filesystemOf: () => options.fs === false ? undefined : treeFs(live.tree),
    },
    browsers: { open: () => Promise.resolve({ endpoint: 'http://127.0.0.1:1', ready: () => Promise.resolve(fakeOf({})) }) },
    probes: () => options.probeFails === true ? Promise.reject(new Error('refused')) : Promise.resolve(probe),
    config, warn,
  }
  return {
    recorder: new TakeoverRecorder(deps), probe, warn, deps,
    set tree(value: Record<string, string[]>) { live.tree = value },
    set cookies(value: CookieFact[][]) { live.cookies = value },
    set urls(value: string[]) { live.urls = value },
  }
}

const signal = new AbortController().signal

describe('TakeoverRecorder', () => {
  it('summarizes what changed between the start and the return and closes the probe', async () => {
    const r = rig()
    r.cookies = [[cookie('old', 'a.test')], [cookie('old', 'a.test'), cookie('session', 'a.test')]]
    await r.recorder.begin(takeover, signal)
    r.urls = ['https://a.test/login?code=1']
    r.tree = { '/work': ['a.txt', 'b.txt'] }
    const text = await r.recorder.summarize(takeover, signal)
    expect(text).toContain('Page origins visited (1): https://a.test')
    expect(text).toContain('Cookies set by domain (1): a.test: session')
    expect(text).toContain('created b.txt')
    expect(r.probe.closed).toBe(1)
    expect(await r.recorder.summarize(takeover, signal)).toBeUndefined()
  })

  it.each(['baseline', 'return'])('reports unknown cookie changes when the %s read fails and hides private diagnostics', async (when) => {
    const r = rig()
    const privateError = new Error('/Users/x/private/profile')
    r.probe.cookies = vi.fn<BrowserProbe['cookies']>()
      .mockImplementationOnce(() => when === 'baseline' ? Promise.reject(privateError) : Promise.resolve([cookie('existing', 'a.test')]))
      .mockImplementationOnce(() => when === 'return' ? Promise.reject(privateError) : Promise.resolve([cookie('existing', 'a.test')]))
    await r.recorder.begin(takeover, signal)
    r.deps.agents = { get: () => undefined }
    const text = await r.recorder.summarize(takeover, signal)
    expect(text).toContain('Cookies set: unknown.')
    expect(text).not.toContain('existing')
    expect(text).toContain('Workspace files touched: unknown.')
    expect(r.warn).toHaveBeenCalledExactlyOnceWith('A takeover recorder could not read browser cookies. Cookie changes are unknown.')
  })

  it.each(['container', 'same-world'] as const)('does not scan a replacement %s workspace at Return', async (isolation) => {
    const r = rig()
    const original = r.deps.bindings
    const filesystemOf = vi.fn((...args: Parameters<typeof original.filesystemOf>) => original.filesystemOf(...args))
    r.deps.bindings = { ...r.deps.bindings, filesystemOf }
    await r.recorder.begin(takeover, signal)
    const next = { data: { environmentId: brandString<EnvironmentId>('env-b'), isolation, workspacePath: '/other' } }
    r.deps.bindings = { current: () => next, filesystemOf }
    r.tree = { '/other': ['private.txt'] }
    const text = await r.recorder.summarize(takeover, signal)
    expect(text).toContain('Workspace files touched: unknown.')
    expect(text).not.toContain('private.txt')
    expect(filesystemOf).toHaveBeenCalledOnce()
  })

  it('ignores takeovers of other surfaces and of unknown Sessions', async () => {
    const r = rig({ known: false })
    await r.recorder.begin(takeover, signal)
    await r.recorder.begin({ ...takeover, id: 't2', surface: 'desktop' }, signal)
    expect(await r.recorder.summarize(takeover, signal)).toBeUndefined()
    expect(await r.recorder.summarize({ ...takeover, id: 't2' }, signal)).toBeUndefined()
  })

  it('reports a browser that cannot be attached and leaves pages and cookies out', async () => {
    const r = rig({ probeFails: true })
    await r.recorder.begin(takeover, signal)
    const text = await r.recorder.summarize(takeover, signal)
    expect(text).toContain('Pages visited: unknown.')
    expect(text).toContain('Cookies set: unknown.')
    expect(r.warn).toHaveBeenCalledWith(expect.stringContaining('could not attach'))
  })

  it('leaves files out when the filesystem is missing or its listing fails', async () => {
    const none = rig({ fs: false })
    await none.recorder.begin(takeover, signal)
    expect(await none.recorder.summarize(takeover, signal)).toContain('Workspace files touched: unknown.')
    const broken = rig()
    broken.deps.bindings = { ...broken.deps.bindings, filesystemOf: () => fakeOf<FileSystem>({ resolve: () => Promise.reject(new Error('gone')) }) }
    await broken.recorder.begin(takeover, signal)
    expect(await broken.recorder.summarize(takeover, signal)).toContain('Workspace files touched: unknown.')
    expect(broken.warn).toHaveBeenCalledWith(expect.stringContaining('list the workspace'))
  })

  it('skips the browser profile directory inside the workspace and the configured ignored directories', async () => {
    const r = rig()
    r.deps.config = Config({ profileDir: '/work/.profile', summaryIgnoredDirectories: ['skipme'] })
    const dirFs = fakeOf<FileSystem>({
      resolve: (path: string) => Promise.resolve({ targetKey: FsTargetKey(path), displayPath: path }),
      listDir: () => Promise.resolve([
        { name: '.profile', type: 'directory', target: { targetKey: FsTargetKey('p'), displayPath: '/work/.profile' } },
        { name: 'skipme', type: 'directory', target: { targetKey: FsTargetKey('s'), displayPath: '/work/skipme' } },
      ] satisfies FsDirEntry[]),
    })
    r.deps.bindings = { ...r.deps.bindings, filesystemOf: () => dirFs }
    await r.recorder.begin(takeover, signal)
    const text = await r.recorder.summarize(takeover, signal)
    expect(text).toContain('Workspace files touched: none.')
  })

  it('stops reading when the summary signal aborts, and dispose closes recordings nobody returned', async () => {
    const r = rig()
    await r.recorder.begin(takeover, signal)
    const abort = new AbortController()
    const pending = r.recorder.summarize(takeover, abort.signal)
    abort.abort(new Error('timeout'))
    await pending
    expect(r.probe.closed).toBe(1)
    const second = rig()
    await second.recorder.begin(takeover, signal)
    await second.recorder.dispose()
    expect(second.probe.closed).toBe(1)
    await second.recorder.dispose()
  })
})
