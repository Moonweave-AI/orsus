// @vitest-environment jsdom
/** The Memory panel, palette mode, settings section, and page path the browser entry registers. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement, type ComponentType } from 'react'
import { brandString } from '@moonweaveai/orsus-brand'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { PaletteMode } from '@moonweaveai/orsus-experimental-client-ui-command-palette/client'
import { apply, MEMORY_EXPLORER_PANEL_ID } from '../src/client/index.ts'
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import type { MemoryExplorerFact, MemoryExplorerSnapshot } from '../src/types.ts'
import { makeStubKnowledgePort } from './support/make-knowledge-port.client.ts'

vi.mock('@moonweaveai/orsus-experimental-client-ui-knowledge/remote', () => ({ default: {} }))

const fibers: { dispose(): Promise<unknown> }[] = []
afterEach(async () => {
  cleanup()
  for (const fiber of fibers.splice(0)) await fiber.dispose()
  window.location.hash = ''
})

const fact: MemoryExplorerFact = {
  id: 'f1', statement: 'Deploys run on Fridays.', entities: [], scopeLayer: 'space', scopeId: 's1', kind: 'fact', trust: 'verified',
  pinned: false, accessCount: 0, validFrom: '2026-10-01T00:00:00Z', sourceSessionId: 'session-9', sourceSeq: 3,
}
const snapshot: MemoryExplorerSnapshot = { spaceId: brandString<MemoryExplorerSnapshot['spaceId']>('s1'), facts: [fact], episodes: [], procedures: [], edges: [], contradictions: [], consolidationRuns: [] }

async function start(options: { breadcrumbs?: unknown; signedOut?: boolean; pending?: boolean } = {}) {
  const ctx = new Context()
  let locale = 'en'
  const localeListeners = new Set<() => void>()
  const t = (key: string, params?: Record<string, string | number>): string => {
    const text = key === 'entity.memory' && locale === 'zh' ? '记忆' : en[key as KnowledgeKey]
    return Object.entries(params ?? {}).reduce((out, [name, value]) => out.replace(`{${name}}`, String(value)), text)
  }
  const views = new Map<string, ComponentType>()
  const modes: PaletteMode[] = []
  const paths = new Map<string, { getSnapshot(): readonly { label: string }[]; subscribe(listener: () => void): () => void }>()
  const openSection = vi.fn()
  const selectPanel = vi.fn()
  const openSession = vi.fn(async () => {})
  const lease = new AbortController()
  const membership = options.pending === true ? { revision: 1, pending: true as const }
    : options.signedOut === true ? { revision: 1 } : { signal: lease.signal, revision: 1 }
  const remote = makeStubKnowledgePort({}, { snapshot })
  ctx.provide('locale', {
    register: () => () => {}, bind: () => t, getLocale: () => ({ active: locale }),
    subscribe: (listener: () => void) => { localeListeners.add(listener); return () => { localeListeners.delete(listener) } },
  } as never)
  ctx.provide('commandPalette', { registerMode: (mode: PaletteMode) => { modes.push(mode); return () => {} } } as never)
  ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => membership, subscribe: () => () => {} })
  ctx.provide('remote.knowledgePage', remote)
  ctx.provide('remote', { knowledgePage: remote, $mount: async () => async () => {} } as never)
  ctx.provide('uiSpaceOpenPage', vi.fn(async () => {}))
  ctx.provide('uiSpaceOpenSession', openSession)
  ctx.provide('settingsNavigation', { openSection } as never)
  ctx.provide('layout', { selectPanel } as never)
  ctx.provide('breadcrumbs', ('breadcrumbs' in options ? options.breadcrumbs : {
    register: (id: string, source: never) => { paths.set(id, source); return () => { paths.delete(id) } },
  }) as never)
  ctx.provide('slots', {
    inject: (_name: string, register: () => () => void) => { register() },
    register: (descriptor: { name: string }, component: ComponentType) => { views.set(descriptor.name, component); return () => {} },
  } as never)
  const fiber = ctx.plugin({ name: 'knowledge-entry-test', apply })
  await fiber.await()
  fibers.push(fiber)
  const show = (name: string) => {
    const View = views.get(name)
    if (View === undefined) throw new Error(`No view for ${name}`)
    return render(createElement(View))
  }
  const switchLocale = (next: string) => { locale = next; for (const listener of localeListeners) listener() }
  return { show, modes, paths, openSection, selectPanel, openSession, switchLocale, localeListeners, fiber }
}

describe('page path', () => {
  it('names the Memory page in the current language until the plugin is disposed', async () => {
    const entry = await start()
    const path = entry.paths.get(MEMORY_EXPLORER_PANEL_ID)
    if (path === undefined) throw new Error('No page path')
    const changed = vi.fn()
    const stop = path.subscribe(changed)
    expect(path.getSnapshot().map(crumb => crumb.label)).toEqual([en['entity.memory']])
    entry.switchLocale('zh')
    expect(path.getSnapshot().map(crumb => crumb.label)).toEqual(['记忆'])
    expect(changed).toHaveBeenCalledOnce()
    stop()
    await entry.fiber.dispose()
    expect(entry.paths.size).toBe(0)
    expect(entry.localeListeners.size).toBe(0)
  })

  it.each([[null], ['path'], [{}], [{ register: 'no' }]])('adds no path when the breadcrumbs service is %o', async (breadcrumbs) => {
    const entry = await start({ breadcrumbs })
    expect(entry.paths.size).toBe(0)
    expect(entry.localeListeners.size).toBe(0)
  })
})

describe('Memory panel', () => {
  it('opens on Summary, moves between the tabs by address, and opens a source chat from the list', async () => {
    const entry = await start()
    entry.show('main')
    expect(await screen.findByRole('tab', { name: en['memory.tab.summary'] })).toHaveProperty('ariaSelected', 'true')
    fireEvent.click(screen.getByRole('tab', { name: en['memory.tab.all'] }))
    expect(window.location.hash).toBe('#/memory/all')
    fireEvent.click(await screen.findByText(fact.statement))
    fireEvent.click(await screen.findByRole('button', { name: en['memory.sources.openSession'] }))
    await waitFor(() => { expect(entry.openSession).toHaveBeenCalledWith('session-9', 3, expect.any(AbortSignal)) })
    act(() => { window.location.hash = '#/memory/map' })
    await waitFor(() => { expect(document.querySelector('[data-memory-map]')).toBeTruthy() })
  })

  it('opens the model settings from the workspace settings', async () => {
    const entry = await start()
    entry.show('main')
    fireEvent.click(await screen.findByRole('button', { name: en['memory.toolbar.settings'] }))
    fireEvent.click(await within(screen.getByRole('dialog')).findByRole('button', { name: en['memory.settings.openOrsusModels'] }))
    expect(entry.openSection).toHaveBeenLastCalledWith('models')
  })

  it('says on the panel and in settings that the Space is not open, and offers another try', async () => {
    const entry = await start({ signedOut: true })
    entry.show('main')
    entry.show('settings.section')
    expect(screen.getAllByRole('status').map(node => node.textContent)).toEqual([en['error.unauthenticated'], en['error.unauthenticated']])
    expect(screen.getAllByRole('button', { name: kit.en.memberPageRetry })).toHaveLength(2)
  })
})

describe('pending member', () => {
  it('shows a busy surface without sign-in text on the panel, settings, and palette modes', async () => {
    const entry = await start({ pending: true })
    entry.show('main')
    entry.show('settings.section')
    for (const mode of entry.modes) render(mode.render({ text: '', setText: () => {}, close: () => {} }))
    const waiting = screen.getAllByLabelText(kit.en.pageLoading)
    expect(waiting.map(node => node.getAttribute('aria-busy'))).toEqual(['true', 'true', 'true', 'true'])
    expect(screen.queryByText(en['error.unauthenticated'])).toBeNull()
  })
})

describe('Memory settings section', () => {
  it('opens the workspace and the model settings', async () => {
    const entry = await start()
    entry.show('settings.section')
    fireEvent.click(await screen.findByRole('button', { name: en['memory.settings.openOrsusModels'] }))
    expect(entry.openSection).toHaveBeenLastCalledWith('models')
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.openWorkspace'] }))
    expect(entry.selectPanel).toHaveBeenCalledWith(MEMORY_EXPLORER_PANEL_ID)
  })
})

describe('Memory palette mode', () => {
  it('closes the palette before opening the model settings', async () => {
    const entry = await start()
    const close = vi.fn()
    const mode = entry.modes.find(item => item.id === 'memory-explorer')
    if (mode === undefined) throw new Error('No memory mode')
    await act(async () => { render(mode.render({ text: '', setText: () => {}, close })) })
    await screen.findByText(fact.statement)
    fireEvent.click(screen.getByRole('button', { name: en['memory.toolbar.settings'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['memory.settings.openOrsusModels'] }))
    expect(close).toHaveBeenCalled()
    expect(entry.openSection).toHaveBeenLastCalledWith('models')
  })
})
