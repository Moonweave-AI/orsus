// @vitest-environment jsdom
/** Official summaries and detail pages use actual Loader facts in both languages. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/dsh-brand'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { bindSnapshotSelector } from '@moonweaveai/dsh-client-test-runtime'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { NativeToolCard } from '../src/client/NativeToolCard.tsx'
import type { NativeToolCardProps } from '../src/client/NativeToolCard.tsx'
import { en, zh } from '../src/client/locales.ts'
import type { NativePluginEntry, NativePluginInventoryState } from '../src/client/inventory.ts'
import { NS } from '../src/client/index.ts'
import type { GlobalStandardProps } from '@moonweaveai/dsh-client-ui-slots'

const contexts: Context[] = []
afterEach(async () => { cleanup(); for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })
const active: NativePluginEntry = { entryId: brandString<NativePluginEntry['entryId']>('cantilune-work'),
  moduleName: '@moonweaveai/dsh-cantilune-tools/work', enabled: true, fiberPhase: 'active' }

function card(state: NativePluginInventoryState, view: 'summary' | 'page' = 'page', language: 'en' | 'zh' = 'en') {
  const store = createSnapshotStore(state), reload = vi.fn()
  const ctx = new Context()
  contexts.push(ctx)
  const locale = new LocaleRuntime(ctx)
  locale.register(NS, { en, zh })
  locale.setLocale(language)
  // This card reads only the explicitly supplied hook and locale, without the aggregate framework seats.
  const props: NativeToolCardProps = { ...({} as GlobalStandardProps), view, group: 'work', reload,
    t: locale.bind(NS), useNativePlugins: bindSnapshotSelector(store) }
  const result = render(<NativeToolCard {...props} />)
  return { ...result, reload }
}

it.each(['en', 'zh'] as const)('renders the official summary in %s from actual active inventory', async (language) => {
  const { container } = card({ status: 'ready', snapshot: { entries: [active] } }, 'summary', language)
  await expect(container.textContent).toMatchFileSnapshot(`./expected/summary.${language}.txt`)
  expect(screen.queryByRole('button')).toBeNull()
})

it('reports no configured entry rather than fabricating an active group', () => {
  card({ status: 'ready', snapshot: { entries: [] } })
  expect(screen.getByText(en['status.notConfigured'])).toBeTruthy()
  expect(screen.getByText(en.absentHint)).toBeTruthy()
  expect(screen.queryByText(en['status.active'])).toBeNull()
})

it('retains previous entry facts with a visible failure and retry while marking their current status unknown', () => {
  const { reload } = card({ status: 'failed', snapshot: { entries: [active] } })
  expect(screen.getByRole('alert').textContent).toBe(en.loadFailed)
  expect(screen.getByText(en.staleHint)).toBeTruthy()
  expect(screen.getByText(en['status.unavailable'])).toBeTruthy()
  expect(screen.getByText(active.entryId)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.refresh }))
  expect(reload).toHaveBeenCalledOnce()
})

it('shows effective disabled state independently from a retained Fiber phase', () => {
  card({ status: 'ready', snapshot: { entries: [{ ...active, enabled: false }] } })
  expect(screen.getAllByText(en['status.disabled'])).toHaveLength(2)
  expect(screen.getByText(en['phase.active'])).toBeTruthy()
  expect(screen.getByText(en.scopeHint)).toBeTruthy()
})
