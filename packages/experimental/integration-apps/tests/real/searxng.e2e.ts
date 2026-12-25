/**
 * SearXNG against a real local server. Runs only when `SEARXNG_URL` is set.
 * The local test instance has no outbound internet, so external engines return empty result lists while `/config`,
 * `/healthz`, `/autocompleter`, and local answerer/plugin queries exercise the live server directly.
 */

import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { searxng } from '../../src/apps/searxng.ts'
import { appContext, run } from '../support/app-server.ts'

const env = (name: string): string => process.env[name] ?? ''

const present = (item: string | undefined): readonly string[] => item === undefined ? [] : [item]

function resultFields(view: ResultView): readonly string[] {
  switch (view.kind) {
    case 'items':
      return [
        view.title, ...(view.details ?? []), ...present(view.state?.field),
        ...present(view.person), ...present(view.at), ...present(view.tags), ...present(view.url), ...present(view.group),
      ]
    case 'messages': return [view.author, view.text, ...present(view.at), ...present(view.place), ...present(view.url)]
    case 'files': return [view.name, ...present(view.folder), ...present(view.size), ...present(view.at), ...present(view.url)]
    case 'agenda': return [view.title, view.start, ...present(view.end), ...present(view.place), ...present(view.url)]
    case 'figures': return [view.name, view.value, ...present(view.unit), ...present(view.series), ...present(view.state?.field)]
    case 'table': return (view.columns ?? []).map(column => column.field)
    case 'document': return [view.text, ...present(view.title), ...present(view.url)]
    case 'image': return [view.svg, ...present(view.title)]
  }
}

function readField(target: unknown, path: string): unknown {
  let current: unknown = target
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

describe.skipIf(env('SEARXNG_URL') === '')('a real SearXNG server', () => {
  const baseUrl = () => env('SEARXNG_URL').replace(/\/+$/u, '')
  const context = (maxItems = 50, url = baseUrl()) => appContext(searxng, { baseUrl: url, maxItems })

  it('checks the instance, covers every read operation, presentation views, maxItems truncation, and not-found', async () => {
    // Sign-in check (SearXNG itself has no built-in auth layer; Basic auth refusal requires a proxy).
    const checked = await searxng.check(context())
    expect(checked.account).not.toBe('')
    expect(checked.version).toMatch(/^\d{4}\.\d{2}\.\d{2}/u)
    expect(checked.detail?.en).toMatch(/^\d+ engines$/u)
    expect(checked.detail?.zh).toMatch(/^\d+ 个搜索引擎$/u)

    // HTTP Basic auth header is accepted without breaking an open instance.
    const checkedWithBasic = await searxng.check(appContext(searxng, {
      baseUrl: baseUrl(),
      method: 'password',
      values: { user: 'search', password: 'unused' },
    }))
    expect(checkedWithBasic).toEqual(checked)

    // instance.health
    const health = await run(searxng, 'instance.health', {}, context())
    expect(health.data).toEqual({ healthy: true, status: 200, message: 'OK' })

    // instance.config: enabledOnly truncation (more: true) vs full list (more: false), and disabled engines.
    const enabledLimited = await run(searxng, 'instance.config', { enabledOnly: true }, context(20))
    const enabledLimitedData = enabledLimited.data as object as {
      instanceName: string
      version: string
      categories: readonly string[]
      autocomplete: string
      safeSearch: number
      engines: readonly { name: string; shortcut: string; enabled: boolean; categories: readonly string[] }[]
    }
    expect(enabledLimited.more).toBe(true)
    expect(enabledLimitedData.instanceName).toBe(checked.account)
    expect(enabledLimitedData.version).toBe(checked.version)
    expect(enabledLimitedData.categories).toEqual(expect.arrayContaining(['general', 'news', 'images']))
    expect(typeof enabledLimitedData.safeSearch).toBe('number')
    expect(enabledLimitedData.engines).toHaveLength(20)
    expect(enabledLimitedData.engines.every(engine => engine.enabled)).toBe(true)

    const enabledAll = await run(searxng, 'instance.config', { enabledOnly: true }, context(500))
    const enabledAllData = enabledAll.data as object as { engines: readonly { enabled: boolean }[] }
    expect(enabledAll.more).toBe(false)
    expect(enabledAllData.engines.length).toBeGreaterThan(20)
    expect(enabledAllData.engines.every(engine => engine.enabled)).toBe(true)

    const allEngines = await run(searxng, 'instance.config', { enabledOnly: false }, context(500))
    const allEnginesData = allEngines.data as object as { engines: readonly { enabled: boolean }[] }
    expect(allEngines.more).toBe(false)
    expect(allEnginesData.engines.length).toBeGreaterThan(enabledAllData.engines.length)
    expect(allEnginesData.engines.some(engine => !engine.enabled)).toBe(true)

    // suggestions.list (/autocompleter returns a 5-element OpenSearch/Chromium JSON array on real SearXNG).
    const suggestions = await run(searxng, 'suggestions.list', { query: 'searx' }, context())
    expect(suggestions.more).toBe(false)
    expect(suggestions.data).toEqual({ query: 'searx', suggestions: expect.any(Array) as string[] })

    const unicodeSuggestions = await run(searxng, 'suggestions.list', { query: '搜索' }, context())
    expect(unicodeSuggestions.more).toBe(false)
    expect(unicodeSuggestions.data).toEqual({ query: '搜索', suggestions: expect.any(Array) as string[] })

    // web.search: local built-in plugins and answerers return real answers even without outbound internet.
    const hashSearch = await run(searxng, 'web.search', { query: 'sha256 hello' }, context())
    expect(hashSearch.more).toBe(false)
    expect(hashSearch.data).toMatchObject({
      query: 'sha256 hello',
      answers: ['sha256 hash digest: 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'],
      infoboxes: [],
      suggestions: [],
      results: [],
    })

    const avgSearch = await run(searxng, 'web.search', { query: 'avg 1 2 3' }, context())
    expect(avgSearch.more).toBe(false)
    expect((avgSearch.data as object as { answers: readonly string[] }).answers[0]).toContain('avg(1, 2, 3) = 2')

    const unitSearch = await run(searxng, 'web.search', { query: '100 C to F' }, context())
    expect(unitSearch.more).toBe(false)
    expect((unitSearch.data as object as { answers: readonly string[] }).answers).toContain('212 °F')

    // web.search with filters and explicit page number (returns empty results offline).
    const filteredWeb = await run(searxng, 'web.search', {
      query: 'postgres',
      categories: ['general', 'it'],
      engines: ['duckduckgo', 'github'],
      language: 'en',
      timeRange: 'month',
      safeSearch: 1,
      page: 1,
    }, context())
    expect(filteredWeb.more).toBe(false)
    expect(filteredWeb.data).toMatchObject({
      query: 'postgres',
      answers: [],
      infoboxes: [],
      suggestions: [],
      results: [],
    })

    const secondPageWeb = await run(searxng, 'web.search', { query: 'postgres', page: 2 }, context())
    expect(secondPageWeb.more).toBe(false)
    expect((secondPageWeb.data as object as { results: readonly unknown[] }).results).toEqual([])

    // Invalid language is rejected by real SearXNG with HTTP 400.
    await expect(run(searxng, 'web.search', { query: 'postgres', language: 'not-a-valid-lang' }, context()))
      .rejects.toMatchObject({ problem: 'rejected', status: 400 })

    // news.search & images.search (external engines return empty arrays without internet).
    const news = await run(searxng, 'news.search', { query: 'postgres', timeRange: 'week', language: 'en', safeSearch: 1 }, context())
    expect(news.more).toBe(false)
    expect(news.data).toEqual([])

    const images = await run(searxng, 'images.search', { query: 'diagram', language: 'en', timeRange: 'month', safeSearch: 1 }, context())
    expect(images.more).toBe(false)
    expect(images.data).toEqual([])

    // Live views and result forms of presentation (SearXNG omits scope and events).
    const presentation = searxng.presentation
    expect(presentation).toBeDefined()
    if (presentation !== undefined) {
      expect(presentation.scope).toBeUndefined()
      for (const view of presentation.views) {
        const out = await run(searxng, view.operation, view.input, context())
        const form = presentation.results[view.operation]
        expect(form, `missing result form for ${view.operation}`).toBeDefined()
        if (form === undefined) continue
        const container = 'rows' in form && form.rows !== undefined
          ? readField(out.data, form.rows)
          : out.data
        if (Array.isArray(container)) {
          expect(container.length, `view ${view.id} returned no rows`).toBeGreaterThan(0)
          for (const field of resultFields(form)) {
            expect(readField(container[0], field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
          }
        } else {
          for (const field of resultFields(form)) {
            expect(readField(container, field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
          }
        }
      }

      const suggestionsForm = presentation.results['suggestions.list']
      expect(suggestionsForm).toBeDefined()
      if (suggestionsForm !== undefined) {
        for (const field of resultFields(suggestionsForm)) {
          expect(readField(suggestions.data, field), `suggestions.list missing ${field}`).toBeDefined()
        }
      }
    }

    // Not-found: unknown subpath on the real SearXNG server returns 404 HTML mapped to problem: 'not-found'.
    const missingContext = context(50, `${baseUrl()}/does-not-exist-404`)
    await expect(searxng.check(missingContext)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(searxng, 'suggestions.list', { query: 'test' }, missingContext)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(searxng, 'web.search', { query: 'test' }, missingContext)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(searxng, 'instance.health', {}, missingContext)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
  })
})
