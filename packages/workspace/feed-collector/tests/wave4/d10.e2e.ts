/** Opt-in live checks for the registered Host search and retained item detail paths. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/orsus-client-connection'
import type { RemoteInvocation } from '@moonweaveai/orsus-typert-protocol'
import { describe, expect, it } from 'vitest'
import FeedController from '../../src/index.ts'

const anyString: unknown = expect.any(String)
const anything: unknown = expect.anything()
const datasetUrl: unknown = expect.stringMatching(/^https:\/\/www\.kaggle\.com\/datasets\//)
const rstudio: unknown = expect.stringMatching(/RStudio/i)
const abstractHeading: unknown = expect.stringMatching(/## Abstract/i)
const paperTitle: unknown = expect.stringMatching(/Multi-Head Attention/i)
const express: unknown = expect.stringMatching(/Express/i)

describe.runIf(process.env.ORSUS_TEST_PUBLIC_FEEDS === '1')('Kaggle public search and topic detail', () => {
  it('searches the native dataset catalog and reads a retained topic using the Host collector', async () => {
    const ctx = new Context()
    const owner = new Peer(ctx, { principal: { kind: 'owner' } })
    try {
      const invocation: RemoteInvocation = {
        peer: owner, request: { namespace: 'feeds', method: 'search', args: {} },
        service: 'feedController', signal: new AbortController().signal,
        uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
      }
      const feeds = new FeedController(ctx.extend({ invocation }), {
        timeoutMs: 30_000, maxBytes: 2_097_152, maxItems: 30, maxItemBodyBytes: 65_536,
        refreshIntervalMs: 60_000, maxInputReads: 4, maxInputRedirects: 3,
        mastodonAuthorizationTimeoutMs: 300_000, authorizationBroker: 'https://auth.moonweaveai.org',
      })
      const source = feeds.catalog().find(row => row.name === 'Kaggle')!
      const search = await feeds.search({ source: source.id, mode: 'native', query: 'iris', limit: 3 })
      expect(search).toMatchObject({ status: 'ok', mode: 'native', items: [{ item: { url: datasetUrl } }, anything, anything] })
      const topics = await feeds.readInput(source.id, 'F3', 'zillow/zecon')
      if (topics.status !== 'ok') throw new Error(`Kaggle discussion collection: ${topics.status}`)
      const topic = topics.items.find(row => row.id === '156180')
      expect(topic?.ref).toBeDefined()
      const result = await feeds.readItem(topic!.ref!)
      expect(result).toMatchObject({
        status: 'ok', content: { kind: 'full', format: 'html', text: rstudio },
      })
    } finally {
      await owner.dispose()
      await ctx.fiber.dispose()
    }
  })
})

describe.runIf(process.env.ORSUS_TEST_PUBLIC_FEEDS === '1')('official provider recovery', { retry: 0 }, () => {
  it.each([
    { sourceName: '魔搭ModelScope', flow: 'F4', expected: /#1 · \d+ downloads/, url: /^https:\/\/modelscope\.cn\/models\// },
    { sourceName: 'GitLab', flow: 'F4', expected: /#1 · \d+ stars · public GitLab\.com projects/, url: /^https:\/\/gitlab\.com\// },
    { sourceName: 'PyPI', flow: 'F4', expected: /#1 · \d+ downloads · \d{4}-\d{2} · ClickPy/, url: /^https:\/\/pypi\.org\/project\// },
    { sourceName: 'npm', flow: 'F4', expected: /#1 · \d+ monthly jsDelivr CDN requests/, url: /^https:\/\/www\.npmjs\.com\/package\// },
    { sourceName: 'SourceForge', flow: 'F4', expected: /#1 · .+ downloads last week/, url: /^https:\/\/sourceforge\.net\/projects\// },
    { sourceName: 'Papers with Code', flow: 'F4', expected: /trending score.+Hugging Face successor/, url: /^https:\/\/paperswithcode\.co\/paper\// },
    { sourceName: 'Figshare', flow: 'F4', expected: /total views/, url: /^https:\/\/figshare\.com\/articles\// },
    { sourceName: 'Figshare', flow: 'F5', url: /^https:\/\/figshare\.com\/articles\// },
    { sourceName: 'F-Droid', flow: 'F4', expected: /#1.+downloads over one year/, url: /^https:\/\/f-droid\.org\/packages\// },
    { sourceName: 'Docker Hub', flow: 'F4', expected: /Docker Official Images/, url: /^https:\/\/hub\.docker\.com\/_\// },
    { sourceName: 'Docker Hub', flow: 'F5', url: /^https:\/\/hub\.docker\.com\/_\// },
    { sourceName: 'Semantic Scholar', flow: 'F4', expected: /cumulative citations · \d{4} publication year/, url: /^https:\/\/www\.semanticscholar\.org\/paper\// },
    { sourceName: 'Hugging Face', flow: 'F3', url: /^https:\/\/huggingface\.co\/spaces\/huggingface\/HuggingDiscussions\/discussions\// },
    { sourceName: 'Hugging Face Daily Papers', flow: 'F1', expected: /community picks/, url: /^https:\/\/huggingface\.co\/papers\// },
    { sourceName: 'Hugging Face Daily Papers', flow: 'F5', url: /^https:\/\/huggingface\.co\/papers\// },
    { sourceName: 'Hugging Face', flow: 'F5', url: /^https:\/\/(?:huggingface\.co\/blog\/|github\.com\/huggingface\/blog\/)/ },
    { sourceName: 'HuggingFace中文社区', flow: 'F5', url: /^https:\/\/(?:huggingface\.co\/blog\/zh\/|github\.com\/huggingface\/blog\/blob\/main\/zh\/)/ },
  ] as const)('reads $sourceName $flow through the Host', async ({ sourceName, flow, url, ...spec }) => {
    const ctx = new Context()
    try {
      const feeds = new FeedController(ctx, {
        timeoutMs: 15_000, maxBytes: 2_097_152, maxItems: 30, maxItemBodyBytes: 65_536,
        refreshIntervalMs: 60_000, maxInputReads: 4, maxInputRedirects: 3,
        mastodonAuthorizationTimeoutMs: 300_000, authorizationBroker: 'https://auth.moonweaveai.org',
      })
      const source = feeds.catalog().find(row => row.name === sourceName)!
      const result = await feeds.read(source.id, flow)
      if (result.status !== 'ok') throw new Error(`${sourceName} ${flow}: ${result.status}`)
      expect(result.items.length).toBeGreaterThan(0)
      const first = result.items[0]!
      if (sourceName === 'Figshare' && flow === 'F4' && first.url === undefined) {
        expect(first.summary).toMatch(/article metadata unavailable/)
      } else {
        expect(first.url).toMatch(url)
      }
      if ('expected' in spec && spec.expected) expect(result.items[0]?.summary).toMatch(spec.expected)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe.runIf(process.env.ORSUS_TEST_PUBLIC_FEEDS === '1')('selected developer and research subscriptions', { retry: 0 }, () => {
  it.each([
    { name: 'Figshare', selection: '8793057', url: /^https:\/\/rs\.figshare\.com\/articles\//,
      summary: { origin: 'native', text: anyString } },
    { name: 'Zenodo', selection: 'openaire', url: /^https:\/\/zenodo\.org\/records\//,
      summary: { origin: 'native', text: anyString } },
    { name: 'Replicate', selection: 'lucataco/real-esrgan', url: /^https:\/\/replicate\.com\/lucataco\/real-esrgan\/versions\/[a-f0-9]{64}$/,
      summary: { text: 'Replicate · published model version' } },
  ])('collects and searches $name selected resource updates', async ({ name, selection, url, summary }) => {
    const ctx = new Context()
    const owner = new Peer(ctx, { principal: { kind: 'owner' } })
    try {
      const invocation: RemoteInvocation = {
        peer: owner, request: { namespace: 'feeds', method: 'read', args: {} },
        service: 'feedController', signal: new AbortController().signal,
        uplink: async function* () {},
      }
      const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({ timeoutMs: 20_000 }))
      const source = feeds.catalog().find(row => row.name === name)!
      const collection = await feeds.readInput(source.id, 'F2', selection)
      if (collection.status !== 'ok' || !collection.items[0]?.ref) {
        throw new Error(`${name} subscription collection: ${collection.status}`)
      }
      const first = collection.items[0]
      expect(first.url).toMatch(url)
      const search = await feeds.search({ mode: 'collected', source: source.id, flow: 'F2', query: first.title.slice(0, 80) })
      const retainedMatches: unknown = expect.arrayContaining([expect.objectContaining({ ref: first.ref })])
      expect(search).toMatchObject({ status: 'ok', items: retainedMatches })
      expect(await feeds.readItem(first.ref!)).toMatchObject({
        status: 'ok', content: { kind: 'summary', ...summary },
      })
    } finally {
      await owner.dispose()
      await ctx.fiber.dispose()
    }
  })
})

describe.runIf(process.env.ORSUS_TEST_PUBLIC_FEEDS === '1')('Hugging Face public resource and native read', { retry: 0 }, () => {
  it('reads a selected Hub discussion and searches and reads available paper bodies', async () => {
    const ctx = new Context()
    const owner = new Peer(ctx, { principal: { kind: 'owner' } })
    try {
      const invocation: RemoteInvocation = {
        peer: owner, request: { namespace: 'feeds', method: 'search', args: {} },
        service: 'feedController', signal: new AbortController().signal,
        uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
      }
      const feeds = new FeedController(ctx.extend({ invocation }), {
        timeoutMs: 15_000, maxBytes: 2_097_152, maxItems: 30, maxItemBodyBytes: 65_536,
        refreshIntervalMs: 60_000, maxInputReads: 4, maxInputRedirects: 3,
        mastodonAuthorizationTimeoutMs: 300_000, authorizationBroker: 'https://auth.moonweaveai.org',
      })
      const hub = feeds.catalog().find(row => row.name === 'Hugging Face')!
      const topics = await feeds.readInput(hub.id, 'F3', 'model:openai/whisper-large-v3')
      if (topics.status !== 'ok') throw new Error(`Hugging Face F3: ${topics.status}`)
      expect(topics.items[0]?.ref).toBeDefined()
      expect(await feeds.readItem(topics.items[0]!.ref!)).toMatchObject({
        status: 'ok', content: { kind: 'full', format: 'text', text: anyString },
      })

      const papers = feeds.catalog().find(row => row.name === 'Hugging Face Daily Papers')!
      const submitted = await feeds.readInput(papers.id, 'F5', 'akhaliq')
      if (submitted.status !== 'ok') throw new Error(`Hugging Face Daily Papers F5 input: ${submitted.status}`)
      expect(submitted.items.length).toBeGreaterThan(0)
      const search = await feeds.search({ source: papers.id, flow: 'F5', mode: 'native', query: 'Speech Recognition and Multi-Speaker Diarization of Long Conversations', limit: 5 })
      if (search.status !== 'ok') throw new Error(`Hugging Face Daily Papers native search: ${search.status}`)
      const exact = search.items.find(row => row.item.id === '2005.08072')
      expect(exact?.item.ref).toBeDefined()
      expect(await feeds.readItem(exact!.item.ref!)).toMatchObject({
        status: 'ok', content: { kind: 'full', format: 'text', text: abstractHeading },
      })
    } finally {
      await owner.dispose()
      await ctx.fiber.dispose()
    }
  })
})

describe.runIf(process.env.ORSUS_TEST_PUBLIC_FEEDS === '1')('Papers with Code successor native read', { retry: 0 }, () => {
  it('reads a selected author, uses keyword search, and reads a converted paper', async () => {
    const ctx = new Context()
    const owner = new Peer(ctx, { principal: { kind: 'owner' } })
    try {
      const invocation: RemoteInvocation = {
        peer: owner, request: { namespace: 'feeds', method: 'search', args: {} },
        service: 'feedController', signal: new AbortController().signal,
        uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
      }
      const feeds = new FeedController(ctx.extend({ invocation }), {
        timeoutMs: 20_000, maxBytes: 2_097_152, maxItems: 30, maxItemBodyBytes: 65_536,
        refreshIntervalMs: 60_000, maxInputReads: 4, maxInputRedirects: 3,
        mastodonAuthorizationTimeoutMs: 300_000, authorizationBroker: 'https://auth.moonweaveai.org',
      })
      const source = feeds.catalog().find(row => row.name === 'Papers with Code')!
      const updates = await feeds.readInput(source.id, 'F5', '251723')
      if (updates.status !== 'ok') throw new Error(`Papers with Code F5: ${updates.status}`)
      expect(updates.items.length).toBeGreaterThan(0)
      const search = await feeds.search({ source: source.id, flow: 'F5', mode: 'native', query: 'Attention Is All You Need', limit: 5 })
      if (search.status !== 'ok') throw new Error(`Papers with Code native search: ${search.status}`)
      const item = search.items.find(row => row.item.url === 'https://paperswithcode.co/paper/1706.03762')
      expect(item?.item.ref).toBeDefined()
      const detail = await feeds.readItem(item!.item.ref!)
      expect(detail).toMatchObject({
        status: 'ok', content: { kind: 'full', origin: 'native', text: paperTitle },
      })
    } finally {
      await owner.dispose()
      await ctx.fiber.dispose()
    }
  })
})

describe.runIf(process.env.ORSUS_TEST_PUBLIC_FEEDS === '1')('GitHub public native read', { retry: 0 }, () => {
  it('reads a GitHub README and a public issue body via native search results', async () => {
    const ctx = new Context()
    const owner = new Peer(ctx, { principal: { kind: 'owner' } })
    try {
      const invocation: RemoteInvocation = {
        peer: owner, request: { namespace: 'feeds', method: 'search', args: {} },
        service: 'feedController', signal: new AbortController().signal,
        uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
      }
      const feeds = new FeedController(ctx.extend({ invocation }), {
        timeoutMs: 15_000, maxBytes: 2_097_152, maxItems: 30, maxItemBodyBytes: 65_536,
        refreshIntervalMs: 60_000, maxInputReads: 4, maxInputRedirects: 3,
        mastodonAuthorizationTimeoutMs: 300_000, authorizationBroker: 'https://auth.moonweaveai.org',
      })
      const source = feeds.catalog().find(row => row.name === 'GitHub')!
      const repos = await feeds.search({ source: source.id, flow: 'F5', mode: 'native', query: 'repo:expressjs/express', limit: 1 })
      if (repos.status !== 'ok') throw new Error(`GitHub repository search: ${repos.status}`)
      expect(repos.items[0]?.item.ref).toBeDefined()
      expect(await feeds.readItem(repos.items[0]!.item.ref!)).toMatchObject({
        status: 'ok', content: { kind: 'full', origin: 'native', text: express },
      })
      const issues = await feeds.search({ source: source.id, flow: 'F3', mode: 'native', query: 'repo:expressjs/express is:issue middleware', limit: 5 })
      if (issues.status !== 'ok') throw new Error(`GitHub issue search: ${issues.status}`)
      expect(issues.items[0]?.item.ref).toBeDefined()
      expect(await feeds.readItem(issues.items[0]!.item.ref!)).toMatchObject({
        status: 'ok', content: { kind: 'full', origin: 'native', text: anyString },
      })
    } finally {
      await owner.dispose()
      await ctx.fiber.dispose()
    }
  })
})
