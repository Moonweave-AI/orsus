/** Takeover summary rendering, redaction, bounds, and the recorder that collects it. */
import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@moonweaveai/dsh-agent'
import { brandString } from '@moonweaveai/dsh-brand'
import type { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import { FsTargetKey, FsVersion, type FileSystem, type FsDirEntry, type FsTarget } from '@moonweaveai/dsh-fs'
import type { SessionId } from '@moonweaveai/dsh-session/types'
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
  it('keeps scheme, host, and path and drops query, fragment, and user information', () => {
    expect(redactUrl('https://user:pw@Example.com:8443/login?token=abc#frag')).toBe('https://example.com:8443/login')
  })

  it('masks long opaque path segments and control characters, and bounds the length', () => {
    expect(redactUrl(`https://a.test/reset/${'A1b2'.repeat(8)}/done`)).toBe('https://a.test/reset/:token/done')
    expect(redactUrl(`https://a.test/${'ab/'.repeat(100)}`)?.endsWith('...')).toBe(true)
    expect(redactUrl('https://a.test/a%0Ab')).toBe('https://a.test/a%0Ab')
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
      'Pages visited (2): https://a.test/login, https://a.test/home',
      'Cookies set by domain (2): a.test: rotated, sid, b.test: csrf',
      'Workspace files touched (3): created made, changed edit, removed gone',
    ].join('\n'))
  })

  it('reports empty observations and a workspace that was not recorded', () => {
    const text = renderTakeoverSummary({ urls: [], cookiesBefore: [], cookiesAfter: [], files: undefined }, LIMITS)
    expect(text).toContain('Pages visited: none recorded.')
    expect(text).toContain('Cookies set: none.')
    expect(text).toContain('Workspace files touched: not recorded.')
    const files = { before: NO_FILES, after: listing({}, true) }
    const quiet = renderTakeoverSummary({ urls: [], cookiesBefore: [], cookiesAfter: [], files }, LIMITS)
    expect(quiet).toContain('Workspace files touched: none (the listing was cut short, so more may exist).')
  })

  it('bounds every list with a count of what it left out and the whole text by characters', () => {
    const urls = ['a', 'b', 'c', 'd', 'e'].map(name => `https://${name}.test/`)
    const cookies = ['a', 'b', 'c', 'd'].flatMap(domain => ['n1', 'n2', 'n3'].map(name => cookie(name, `${domain}.test`)))
    const files = listing(Object.fromEntries(['f1', 'f2', 'f3', 'f4', 'f5'].map(name => [name, '1'])), true)
    const text = renderTakeoverSummary({ urls, cookiesBefore: [], cookiesAfter: cookies, files: { before: NO_FILES, after: files } },
      LIMITS)
    expect(text).toContain('https://c.test/ (+2 more)')
    expect(text).toContain('a.test: n1, n2 (+1 more), b.test: n1, n2 (+1 more) (+2 more)')
    expect(text).toContain('created f3 (+2 more) (the listing was cut short, so more may exist)')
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
  const deps: Rig['deps'] = {
    agents: { get: id => options.known === false ? undefined : id === SESSION ? agent : undefined },
    bindings: {
      current: () => ({ data: { workspacePath: '/work' } }),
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
    r.recorder.begin(takeover)
    r.urls = ['https://a.test/login?code=1']
    r.tree = { '/work': ['a.txt', 'b.txt'] }
    const text = await r.recorder.summarize(takeover, signal)
    expect(text).toContain('Pages visited (1): https://a.test/login')
    expect(text).toContain('Cookies set by domain (1): a.test: session')
    expect(text).toContain('created b.txt')
    expect(r.probe.closed).toBe(1)
    expect(await r.recorder.summarize(takeover, signal)).toBeUndefined()
  })

  it('degrades to the pages and files when cookies cannot be read, and when the Agent is gone at the return', async () => {
    const r = rig()
    r.probe.cookies = () => Promise.reject(new Error('browser gone'))
    r.recorder.begin(takeover)
    r.deps.agents = { get: () => undefined }
    const text = await r.recorder.summarize(takeover, signal)
    expect(text).toContain('Cookies set: none.')
    expect(text).toContain('Workspace files touched: not recorded.')
    expect(r.warn).toHaveBeenCalledWith(expect.stringContaining('read the cookies'), expect.any(Error))
  })

  it('ignores takeovers of other surfaces and of unknown Sessions', async () => {
    const r = rig({ known: false })
    r.recorder.begin(takeover)
    r.recorder.begin({ ...takeover, id: 't2', surface: 'desktop' })
    expect(await r.recorder.summarize(takeover, signal)).toBeUndefined()
    expect(await r.recorder.summarize({ ...takeover, id: 't2' }, signal)).toBeUndefined()
  })

  it('reports a browser that cannot be attached and leaves pages and cookies out', async () => {
    const r = rig({ probeFails: true })
    r.recorder.begin(takeover)
    const text = await r.recorder.summarize(takeover, signal)
    expect(text).toContain('Pages visited: none recorded.')
    expect(text).toContain('Cookies set: none.')
    expect(r.warn).toHaveBeenCalledWith(expect.stringContaining('could not attach'), expect.any(Error))
  })

  it('leaves files out when the filesystem is missing or its listing fails', async () => {
    const none = rig({ fs: false })
    none.recorder.begin(takeover)
    expect(await none.recorder.summarize(takeover, signal)).toContain('Workspace files touched: not recorded.')
    const broken = rig()
    broken.deps.bindings = { ...broken.deps.bindings, filesystemOf: () => fakeOf<FileSystem>({ resolve: () => Promise.reject(new Error('gone')) }) }
    broken.recorder.begin(takeover)
    expect(await broken.recorder.summarize(takeover, signal)).toContain('Workspace files touched: not recorded.')
    expect(broken.warn).toHaveBeenCalledWith(expect.stringContaining('list the workspace'), expect.any(Error))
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
    r.recorder.begin(takeover)
    const text = await r.recorder.summarize(takeover, signal)
    expect(text).toContain('Workspace files touched: none.')
  })

  it('stops reading when the summary signal aborts, and dispose closes recordings nobody returned', async () => {
    const r = rig()
    r.recorder.begin(takeover)
    const abort = new AbortController()
    const pending = r.recorder.summarize(takeover, abort.signal)
    abort.abort(new Error('timeout'))
    await pending
    expect(r.probe.closed).toBe(1)
    const second = rig()
    second.recorder.begin(takeover)
    await second.recorder.dispose()
    expect(second.probe.closed).toBe(1)
    await second.recorder.dispose()
  })
})
