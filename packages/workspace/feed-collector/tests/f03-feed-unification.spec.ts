/**
 * F03 Feed unification and OWN-FEED-AUTH parity tests: verifies workspace ownership,
 * 1:1 provider parity between `services/feed-auth` and canonical `IssuerProviderId` constants,
 * consolidated IMAP mailbox providers, cross-source URL dedup, and HTML/media sanitization.
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { canonicalItemUrl } from '../src/cross-source-search.ts'
import { issuerProviders } from '../src/issuer-providers.ts'
import { mailboxProviders } from '../src/mailbox-providers.ts'
import { extractHtmlImages, safeMediaUrl, stripHtmlToText } from '../src/media-extract.ts'
import {
  BROKER_ISSUER_PROVIDER_IDS,
  BROKER_OAUTH_PROVIDER_IDS,
  BROKER_RELAY_PROVIDER_IDS,
  HOST_LOCAL_ISSUER_PROVIDER_IDS,
  ISSUER_PROVIDER_IDS,
} from '../src/types.ts'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')

function parseWorkerProviderKeys(indexSource: string, mediaSource: string): string[] {
  const providerBlock = /const providers = \{([\s\S]*?)\n\}/.exec(indexSource)?.[1]
  if (!providerBlock) throw new Error('Could not locate providers object in services/feed-auth/src/index.mjs')
  const inlineKeys = [...providerBlock.matchAll(/^\s*([a-z0-9]+):/gm)].map(match => match[1] as string)
  const mediaBlock = /const configs = \{([\s\S]*?)\n\}/.exec(mediaSource)?.[1]
  if (!mediaBlock) throw new Error('Could not locate configs object in services/feed-auth/src/media-oauth.mjs')
  const mediaKeys = [...mediaBlock.matchAll(/^ {2}([a-z0-9]+): \{/gm)].map(match => match[1] as string)
  return [...inlineKeys, ...mediaKeys].sort()
}

describe('F03 Feed unification and OWN-FEED-AUTH', () => {
  it('folds services/feed-auth into pnpm-workspace.yaml without a standalone package-lock.json', async () => {
    expect(existsSync(resolve(REPO_ROOT, 'services/feed-auth/package-lock.json'))).toBe(false)
    expect(existsSync(resolve(REPO_ROOT, 'packages/workspace/feed-collector/src', 'legacy-mailbox-providers.ts'))).toBe(false)
    const workspaceYaml = await readFile(resolve(REPO_ROOT, 'pnpm-workspace.yaml'), 'utf8')
    expect(workspaceYaml).toMatch(/^\s*-\s+services\/feed-auth\s*$/m)
  })

  it('maintains exact 1:1 provider parity between services/feed-auth and canonical provider constants', async () => {
    const workerIndex = await readFile(resolve(REPO_ROOT, 'services/feed-auth/src/index.mjs'), 'utf8')
    const mediaOAuth = await readFile(resolve(REPO_ROOT, 'services/feed-auth/src/media-oauth.mjs'), 'utf8')
    const workerKeys = parseWorkerProviderKeys(workerIndex, mediaOAuth)

    const expectedBroker = [...BROKER_ISSUER_PROVIDER_IDS].sort()
    expect(workerKeys).toEqual(expectedBroker)
    expect(new Set(BROKER_ISSUER_PROVIDER_IDS).size).toBe(BROKER_ISSUER_PROVIDER_IDS.length)
    expect(BROKER_RELAY_PROVIDER_IDS).toEqual(['mastodon'])
    expect(HOST_LOCAL_ISSUER_PROVIDER_IDS).toEqual(['kugou'])
    expect(BROKER_OAUTH_PROVIDER_IDS.filter(id => (BROKER_RELAY_PROVIDER_IDS as readonly string[]).includes(id))).toEqual([])
    expect(BROKER_OAUTH_PROVIDER_IDS.filter(id => (HOST_LOCAL_ISSUER_PROVIDER_IDS as readonly string[]).includes(id))).toEqual([])

    const hostRegistryIds = issuerProviders.map(entry => entry.id).sort()
    expect(hostRegistryIds).toEqual([...ISSUER_PROVIDER_IDS].sort())
    expect(new Set(hostRegistryIds).size).toBe(hostRegistryIds.length)
  })

  it('consolidates all 13 fixed IMAP mailbox providers directly in mailbox-providers.ts', () => {
    const ids = mailboxProviders.map(entry => entry.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toHaveLength(13)
    for (const id of ['mailru', 'yandex', 'sina', 'tencent-enterprise', 'aliyun-enterprise']) {
      expect(ids).toContain(id)
    }
    for (const provider of mailboxProviders) {
      expect(provider.host).toMatch(/^imap\./)
    }
  })

  it('canonicalizes URLs for dedup and strips unsafe HTML and media URLs', () => {
    expect(canonicalItemUrl('https://Example.COM/posts/1/?utm_source=x&fbclid=y&keep=1#section'))
      .toBe('https://example.com/posts/1?keep=1')
    expect(canonicalItemUrl('javascript:alert(1)')).toBeUndefined()
    expect(safeMediaUrl('javascript:alert(1)')).toBeUndefined()
    expect(safeMediaUrl('https://cdn.example.com/img.png')).toBe('https://cdn.example.com/img.png')
    const cleaned = stripHtmlToText('<p>Hello <b>world</b><script>alert(1)</script><style>body{}</style></p>')
    expect(cleaned).toBe('Hello world')
    const imgs = extractHtmlImages('<img src="javascript:alert(1)"><img src="https://cdn.example.com/a.jpg">', undefined)
    expect(imgs).toEqual(['https://cdn.example.com/a.jpg'])
  })
})
