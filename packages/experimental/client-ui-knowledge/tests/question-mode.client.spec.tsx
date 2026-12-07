// @vitest-environment jsdom
/** Knowledge palette turns, source navigation, and member access changes. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import type { PaletteMode } from '@moonweaveai/orsus-experimental-client-ui-command-palette/client'
import { RemoteError, type RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import type { KnowledgeAnswer } from '../src/types.ts'
import { failureKey } from '../src/client/failure.ts'
import { apply } from '../src/client/index.ts'
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import { QuestionMode } from '../src/client/QuestionMode.tsx'
import { QuestionThread } from '../src/client/question-thread.ts'
import type { KnowledgePort } from '../src/client/port.ts'

vi.mock('@moonweaveai/orsus-experimental-client-ui-knowledge/remote', () => ({ default: {} }))

afterEach(() => { cleanup() })

function t(key: string, params?: Record<string, unknown>): string {
  return en[key as KnowledgeKey].replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params?.[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  })
}

const answer: KnowledgeAnswer = {
  threadId: 'thread-1', spaceId: brandString<KnowledgeAnswer['spaceId']>('space-1'), question: 'billing', answer: 'page excerpt\n\nsession excerpt\n\nfact excerpt',
  citations: [
    { kind: 'page', pageId: 'page-1', revisionId: 'rev-1', title: 'Billing guide', excerpt: 'page excerpt' },
    { kind: 'session', sessionId: 'session-1', seq: 4, excerpt: 'session excerpt' },
    { kind: 'fact', factId: 'fact-1', excerpt: 'fact excerpt' },
  ],
}

function port(overrides: Partial<KnowledgePort> = {}): KnowledgePort {
  const emptySnapshot = {
    spaceId: answer.spaceId,
    facts: [],
    episodes: [],
    procedures: [],
    edges: [],
    contradictions: [],
    consolidationRuns: [],
  }
  return {
    ask: vi.fn(async () => ({ ok: true as const, value: answer })),
    saveAsPage: vi.fn(async () => ({ ok: true as const, value: { pageId: 'saved' } })),
    makeTask: vi.fn(async () => ({ ok: true as const, value: { pageId: 'task' } })),
    listMemories: vi.fn(async () => ({ ok: true as const, value: emptySnapshot })),
    createMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-new' } })),
    updateMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-updated' } })),
    verifyMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-verified' } })),
    pinMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    forgetMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    restoreMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-restored' } })),
    resolveContradiction: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    consolidateMemories: vi.fn(async () => ({
      ok: true as const,
      value: { promoted: 0, merged: 0, invalidatedCount: 0, decayed: 0, contradictions: [], summary: 'ok' },
    })),
    ...overrides,
  }
}

function setup(remote = port(), text = 'billing') {
  const lease = new AbortController()
  const thread = new QuestionThread(remote, lease.signal, () => 'zh')
  const setText = vi.fn()
  const close = vi.fn()
  const open = vi.fn(async () => {})
  const view = render(<div role="dialog" aria-label="Command palette"><input aria-label="Search" data-modal-autofocus />
    <QuestionMode text={text} thread={thread} t={t} setText={setText} close={close} open={open} /></div>)
  return { view, lease, thread, setText, close, open, remote }
}

const submit = (): void => { fireEvent.keyDown(screen.getByRole('textbox', { name: 'Search' }), { key: 'Enter' }) }

describe('knowledge failure copy', () => {
  it('maps only known Knowledge errors', () => {
    expect(failureKey({ code: 'knowledge/unauthenticated' })).toBe('error.unauthenticated')
    expect(failureKey({ code: 'knowledge/bad-question' })).toBe('error.badQuestion')
    expect(failureKey({ code: 'knowledge/bad-request' })).toBe('error.badRequest')
    expect(failureKey({ code: 'knowledge/unavailable' })).toBe('error.unavailable')
    expect(failureKey({ code: 'knowledge/forbidden' })).toBe('error.forbidden')
    expect(failureKey({ code: 'knowledge/not-found' })).toBe('error.notFound')
    expect(failureKey({ code: 'other/secret' })).toBe('error.generic')
  })
})

describe('knowledge questions', () => {
  it('submits the palette input and focuses the cited source in the named list', async () => {
    const { close, open, setText, remote } = setup()
    submit()
    expect(setText).toHaveBeenCalledWith('')
    expect(remote.ask).toHaveBeenCalledWith({ question: 'billing' }, expect.any(AbortSignal))
    const answerRegion = await screen.findByRole('status', { name: en['aria.answer'] })
    expect(answerRegion.textContent).toContain('page excerpt')
    expect(document.querySelector('details')?.open).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Show source 1' }))
    const list = screen.getByRole('list', { name: en['aria.citations'] })
    expect(list.children).toHaveLength(3)
    expect(document.activeElement).toBe(list.firstElementChild)
    fireEvent.click(screen.getByRole('button', { name: /Billing guide/ }))
    await act(async () => {})
    expect(open).toHaveBeenCalledWith('space-1', answer.citations[0], expect.any(AbortSignal))
    expect(close).toHaveBeenCalledOnce()
  })

  it('scrolls the newest turn and a revealed source into view when the browser can scroll', async () => {
    const scroll = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll })
    try {
      setup()
      submit()
      await screen.findByRole('status', { name: en['aria.answer'] })
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
      scroll.mockClear()
      fireEvent.click(screen.getByRole('button', { name: 'Show source 1' }))
      expect(scroll).toHaveBeenCalledOnce()
      expect(scroll.mock.contexts[0]).toBe(screen.getByRole('list', { name: en['aria.citations'] }).firstElementChild)
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    }
  })

  it('submits an example and opens the real IDs returned by save and task', async () => {
    const { remote, open } = setup(port(), '')
    fireEvent.click(screen.getByRole('button', { name: en['example.launch'] }))
    expect(remote.ask).toHaveBeenCalledWith({ question: en['example.launch'] }, expect.any(AbortSignal))
    fireEvent.click(await screen.findByRole('button', { name: 'Save as page' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open page' }))
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Make task' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open task' }))
    await act(async () => {})
    expect(remote.saveAsPage).toHaveBeenCalledWith({ threadId: 'thread-1' }, expect.any(AbortSignal))
    expect(remote.makeTask).toHaveBeenCalledWith({ threadId: 'thread-1', language: 'zh' }, expect.any(AbortSignal))
    expect(open).toHaveBeenNthCalledWith(1, 'space-1', { pageId: 'saved' }, expect.any(AbortSignal))
    expect(open).toHaveBeenNthCalledWith(2, 'space-1', { pageId: 'task' }, expect.any(AbortSignal))
  })

  it('shows an empty result without write actions when the Space has no matches', async () => {
    const empty = { ...answer, answer: '', citations: [] }
    setup(port({ ask: vi.fn(async () => ({ ok: true as const, value: empty })) }))
    submit()
    expect(await screen.findByText(en.none)).toBeTruthy()
    expect(screen.queryByRole('list')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save as page' })).toBeNull()
  })

  it('retries the failed question and keeps the answer on a denied write', async () => {
    const ask = vi.fn<KnowledgePort['ask']>()
      .mockRejectedValueOnce(new Error('secret rejection'))
      .mockResolvedValueOnce({ ok: true, value: answer })
    setup(port({ ask, saveAsPage: vi.fn(async () => ({
      ok: false as const, error: new RemoteError('knowledge/forbidden', 'secret write', {}),
    })) }))
    submit()
    expect((await screen.findByRole('alert')).textContent).toContain(en['error.generic'])
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    fireEvent.click(await screen.findByRole('button', { name: en.save }))
    expect((await screen.findByRole('alert')).textContent).toContain(en['error.forbidden'])
    expect(screen.getByRole('status', { name: en['aria.answer'] }).textContent).toContain('page excerpt')
    expect(screen.queryByText(/secret/)).toBeNull()
  })

  it('keeps completed turns while adding follow-ups and discards late replies after New conversation', async () => {
    let finish: ((result: RemoteResult<KnowledgeAnswer>) => void) | undefined
    const ask = vi.fn<KnowledgePort['ask']>()
      .mockResolvedValueOnce({ ok: true, value: answer })
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const { thread } = setup(port({ ask }))
    submit()
    expect(await screen.findByRole('status', { name: en['aria.answer'] })).toBeTruthy()
    act(() => { void thread.ask('another question') })
    expect(screen.getByText('another question')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.clear }))
    expect(ask.mock.calls[1]?.[1]?.aborted).toBe(true)
    await act(async () => { finish?.({ ok: true, value: answer }) })
    expect(screen.queryByRole('status', { name: en['aria.answer'] })).toBeNull()
    expect(screen.getByRole('heading', { name: en['empty.title'] })).toBeTruthy()
  })
})

describe('browser entry', () => {
  it('retains the thread across palette openings and clears it when access is withdrawn', async () => {
    const ctx = new Context()
    const registered: PaletteMode[] = []
    const remote = port()
    ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }) } as never)
    ctx.provide('commandPalette', { registerMode: (mode: PaletteMode) => {
      registered.push(mode)
      return () => {}
    } } as never)
    const listeners = new Set<() => void>()
    const lease = new AbortController()
    let access = { signal: lease.signal, revision: 1 }
    ctx.provide('uiSpaceMemberAccess', {
      getSnapshot: () => access,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    })
    const unmount = vi.fn(async () => {})
    const mount = vi.fn(async () => unmount)
    ctx.provide('remote.knowledgePage', remote)
    ctx.provide('remote', { knowledgePage: remote, $mount: mount } as never)
    const openPage = vi.fn(async () => {})
    const openSession = vi.fn(async () => {})
    ctx.provide('uiSpaceOpenPage', openPage)
    ctx.provide('uiSpaceOpenSession', openSession)
    const fiber = ctx.plugin({ name: 'knowledge-client-test', apply })
    await fiber.await()
    expect(mount).toHaveBeenCalledOnce()
    expect(registered[0]).toMatchObject({ id: 'knowledge-question', prefix: '@' })
    const show = () => render(registered[0]?.render({ text: 'billing', setText: () => {}, close: () => {} }))
    const first = show()
    fireEvent.click(screen.getByRole('button', { name: en.hint }))
    expect(await screen.findByRole('status', { name: en['aria.answer'] })).toBeTruthy()
    first.unmount()
    show()
    expect(screen.getByRole('status', { name: en['aria.answer'] })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show source 2' }))
    fireEvent.click(screen.getByRole('button', { name: /Session session-1/ }))
    await act(async () => {})
    expect(openSession).toHaveBeenCalledWith('session-1', 4, expect.any(AbortSignal))
    act(() => {
      lease.abort()
      access = { signal: lease.signal, revision: 2 }
      for (const listener of listeners) listener()
    })
    expect(screen.queryByRole('list')).toBeNull()
    expect(screen.getByRole('status').textContent).toMatch(/sign in/i)
    await fiber.dispose()
    expect(unmount).toHaveBeenCalledOnce()
  })
})
