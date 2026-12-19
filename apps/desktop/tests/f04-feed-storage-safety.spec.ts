/**
 * F04 desktop feed storage-safety tests: enforces origin checks, prevents cross-origin Bearer-token
 * forwarding in Fastmail JMAP reads, verifies zero storage mutations across all 22 target-site
 * `localStorage`/`sessionStorage` readers, and confirms graceful degradation on blocked/malformed storage.
 */

import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { feeds as wave2B19Feeds } from '../src/feed-sources/wave2/b19.ts'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

const STORAGE_READER_FILES = [
  'apps/desktop/src/feed-sources/wave1/a12.ts',
  'apps/desktop/src/feed-sources/wave2/b08.ts',
  'apps/desktop/src/feed-sources/wave2/b15.ts',
  'apps/desktop/src/feed-sources/wave2/b19.ts',
  'apps/desktop/src/feed-sources/wave4/d01-wechat-channels.ts',
  'apps/desktop/src/feed-sources/wave4/d03-flomo.ts',
  'apps/desktop/src/feed-sources/wave4/d04-51job.ts',
  'apps/desktop/src/feed-sources/wave4/d04-datawhale.ts',
  'apps/desktop/src/feed-sources/wave4/d06-meituan.ts',
  'apps/desktop/src/feed-sources/wave4/d07-kuro.ts',
  'apps/desktop/src/feed-sources/wave4/d07-skland.ts',
  'apps/desktop/src/feed-sources/wave4/d07.ts',
  'apps/desktop/src/feed-sources/wave4/d08-gettr.ts',
  'apps/desktop/src/feed-sources/wave4/d08-truth-social.ts',
  'apps/desktop/src/feed-sources/wave4/d08.ts',
  'apps/desktop/src/feed-sources/wave4/d11-mubu.ts',
  'apps/desktop/src/feed-sources/wave4/d13-eventbrite.ts',
  'apps/desktop/src/feed-sources/wave4/d13-slack-threads.ts',
  'apps/desktop/src/feed-sources/wave5/e01.ts',
  'apps/desktop/src/feed-sources/wave6/creator-community.ts',
  'apps/desktop/src/feed-sources/wave6/federated-accounts.ts',
  'apps/desktop/src/feed-sources/wave7/news-finance.ts',
] as const

async function runFastmailScript(
  origin: string,
  sessionsJson: string,
  apiUrl: string,
): Promise<{ result: unknown; fetchCalls: Array<{ url: string; init: RequestInit | undefined }> }> {
  const fastmailSource = wave2B19Feeds.find(item => item.sourceName === 'Fastmail')
  const command = fastmailSource?.commands.F2
  if (command?.driver !== 'local') throw new Error('Fastmail F2 local reader not found')
  let capturedScript = ''
  const fakePage = {
    goto: vi.fn(async () => undefined),
    evaluate: vi.fn(async (script: unknown) => {
      capturedScript = String(script)
      return { emails: [] }
    }),
  }
  await command.read({ page: fakePage as never, args: {}, fetch: globalThis.fetch })
  expect(capturedScript).toContain("if (location.origin !== 'https://app.fastmail.com')")
  const fetchCalls: Array<{ url: string; init: RequestInit | undefined }> = []
  const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
    fetchCalls.push({ url, init })
    if (url === 'https://api.fastmail.com/jmap/session') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' }, apiUrl }),
      }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ methodResponses: [['Mailbox/query', { ids: ['inbox-1'] }], ['Email/get', { list: [] }]] }),
    }
  })
  const result = await (runInNewContext(capturedScript, {
    location: { origin },
    localStorage: { getItem: () => sessionsJson },
    fetch: fakeFetch,
    URL,
  }) as Promise<unknown>)
  return { result, fetchCalls }
}

describe('F04 desktop feed storage safety', () => {
  it('blocks Fastmail cross-origin document reads and cross-origin Bearer token forwarding', async () => {
    const wrongOrigin = await runFastmailScript(
      'https://evil.example',
      JSON.stringify({ s1: { accessToken: 'secret-token' } }),
      'https://api.fastmail.com/jmap/api/',
    )
    expect(wrongOrigin.result).toEqual({ error: 'session' })
    expect(wrongOrigin.fetchCalls).toHaveLength(0)

    const badApi = await runFastmailScript(
      'https://app.fastmail.com',
      JSON.stringify({ s1: { accessToken: 'secret-token' } }),
      'https://evil.example/steal',
    )
    expect(badApi.result).toEqual({ error: 'session' })
    expect(badApi.fetchCalls).toHaveLength(1)
    expect(badApi.fetchCalls[0]?.url).toBe('https://api.fastmail.com/jmap/session')
    expect(badApi.fetchCalls[0]?.init?.redirect).toBe('error')

    const valid = await runFastmailScript(
      'https://app.fastmail.com',
      JSON.stringify({ s1: { accessToken: 'good-token' } }),
      'https://api.fastmail.com/jmap/api/',
    )
    expect(valid.result).toEqual({ emails: [] })
    expect(valid.fetchCalls).toHaveLength(3)
    expect(valid.fetchCalls.every(call => call.init?.redirect === 'error')).toBe(true)
  })

  it('keeps all 22 target-site storage readers read-only and origin-scoped with guarded parsing', async () => {
    for (const rel of STORAGE_READER_FILES) {
      const text = await readFile(resolve(REPO_ROOT, rel), 'utf8')
      expect(text, `${rel} must not mutate browser storage`).not.toMatch(/(?:local|session)Storage\.(?:setItem|removeItem|clear)\b/)
      expect(text, `${rel} must guard document origin/href`).toMatch(/location\.(?:origin|href)/)
    }

    for (const rel of [
      'apps/desktop/src/feed-sources/wave1/a12.ts',
      'apps/desktop/src/feed-sources/wave2/b19.ts',
      'apps/desktop/src/feed-sources/wave4/d03-flomo.ts',
      'apps/desktop/src/feed-sources/wave4/d06-meituan.ts',
      'apps/desktop/src/feed-sources/wave4/d13-slack-threads.ts',
      'apps/desktop/src/feed-sources/wave5/e01.ts',
      'apps/desktop/src/feed-sources/wave6/federated-accounts.ts',
    ]) {
      const text = await readFile(resolve(REPO_ROOT, rel), 'utf8')
      expect(text, `${rel} must guard storage errors`).toContain('catch (_storageError)')
    }
  })
})
