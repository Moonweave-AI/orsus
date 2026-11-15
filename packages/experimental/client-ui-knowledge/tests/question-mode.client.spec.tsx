// @vitest-environment jsdom
/** Question mode, failure codes, and the palette registration. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import type { ReactElement } from 'react'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { KnowledgeAnswer, KnowledgeWriteResult } from '../src/types.ts'
import { failureKey } from '../src/client/failure.ts'
import { apply, inject } from '../src/client/index.ts'
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import { QuestionMode } from '../src/client/QuestionMode.tsx'
import type { KnowledgePort } from '../src/client/port.ts'

vi.mock('@moonweaveai/dsh-experimental-client-ui-knowledge/remote', () => ({ default: {} }))

afterEach(() => { cleanup() })

function t(key: string, params?: Record<string, unknown>): string {
  return en[key as KnowledgeKey].replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? ''))
}

const answer: KnowledgeAnswer = {
  threadId: 'thread-1', question: 'billing', answer: 'billing excerpt',
  citations: [
    { kind: 'page', pageId: 'page-1', revisionId: 'rev-1', excerpt: 'page excerpt' },
    { kind: 'session', sessionId: 'session-1', seq: 4, excerpt: 'session excerpt' },
    { kind: 'fact', factId: 'fact-1', excerpt: 'fact excerpt' },
  ],
}

function port(overrides: Partial<KnowledgePort> = {}): KnowledgePort {
  return {
    ask: vi.fn(async () => ({ ok: true as const, value: answer })),
    saveAsPage: vi.fn(async () => ({ ok: true as const, value: { pageId: 'saved' } })),
    makeTask: vi.fn(async () => ({ ok: true as const, value: { pageId: 'task' } })),
    ...overrides,
  }
}

describe('failure keys', () => {
  it('maps knowledge codes and hides every other code', () => {
    expect(failureKey({ code: 'knowledge/unauthenticated' })).toBe('error.unauthenticated')
    expect(failureKey({ code: 'knowledge/bad-question' })).toBe('error.badQuestion')
    expect(failureKey({ code: 'knowledge/bad-request' })).toBe('error.badRequest')
    expect(failureKey({ code: 'knowledge/unavailable' })).toBe('error.unavailable')
    expect(failureKey({ code: 'knowledge/forbidden' })).toBe('error.forbidden')
    expect(failureKey({ code: 'knowledge/not-found' })).toBe('error.notFound')
    expect(failureKey({ code: 'other/secret' })).toBe('error.generic')
  })
})

describe('accessibility', () => {
  it('labels the answer as a polite live region and the citations as a list', async () => {
    render(<QuestionMode text="billing" port={port()} t={t} />)
    expect(screen.getByRole('status', { name: en['aria.answer'] }).textContent).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    const region = await screen.findByText('billing excerpt')
    expect(region.closest('[role="status"]')?.getAttribute('aria-label')).toBe(en['aria.answer'])
    expect(screen.getByRole('list', { name: en['aria.citations'] }).children).toHaveLength(3)
  })

  it('omits the citation list for an answer without citations, and wraps long text at narrow widths', async () => {
    const remote = port({ ask: vi.fn(async () => ({ ok: true as const, value: { ...answer, citations: [] } })) })
    render(<QuestionMode text="billing" port={remote} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await screen.findByText('billing excerpt')
    expect(screen.queryByRole('list')).toBeNull()
    const sheet = readFileSync(resolve(import.meta.dirname, '../src/client/QuestionMode.module.css'), 'utf8')
    expect(sheet).toContain('overflow-wrap: anywhere')
    expect(sheet).toContain('@media (max-width: 520px)')
    expect(sheet).toMatch(/:focus-visible[^{]*\{[^}]*outline: 2px solid/)
  })
})

describe('question mode', () => {
  it('asks, shows citations, and saves or creates a task', async () => {
    const remote = port()
    render(<QuestionMode text="billing" port={remote} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(await screen.findByText('billing excerpt')).toBeTruthy()
    expect(screen.getByText('Page page-1, revision rev-1')).toBeTruthy()
    expect(screen.getByText('Session session-1, event 4')).toBeTruthy()
    expect(screen.getByText('Fact fact-1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save as page' }))
    expect(await screen.findByText('Saved as a page.')).toBeTruthy()
    expect(screen.getByText('billing excerpt')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Make task' }))
    expect(await screen.findByText('Task created.')).toBeTruthy()
    expect(remote.ask).toHaveBeenCalledWith({ question: 'billing' }, expect.any(AbortSignal))
    expect(remote.saveAsPage).toHaveBeenCalledWith({ threadId: 'thread-1' }, undefined)
    expect(remote.makeTask).toHaveBeenCalledWith({ threadId: 'thread-1' }, undefined)
  })

  it('shows an empty hint and disables Ask until there is text', () => {
    render(<QuestionMode text="  " port={port()} t={t} />)
    expect(screen.getByText('Write a question first.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ask' }).hasAttribute('disabled')).toBe(true)
  })

  it('shows a failure code without the remote message', async () => {
    const remote = port({ ask: vi.fn(async () => ({ ok: false as const, error: new RemoteError('knowledge/unavailable', 'secret backend', {}) })) })
    render(<QuestionMode text="billing" port={remote} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Knowledge answers are unavailable.')
    expect(screen.queryByText('secret backend')).toBeNull()
  })

  it('shows a generic notice when the call rejects', async () => {
    const remote = port({ ask: vi.fn(async () => { throw new Error('secret rejection') }) })
    render(<QuestionMode text="billing" port={remote} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Could not finish. Try again.')
    expect(screen.queryByText('secret rejection')).toBeNull()
  })

  it('keeps the answer visible when save fails or rejects', async () => {
    const remote = port({
      saveAsPage: vi.fn(async () => ({ ok: false as const, error: new RemoteError('knowledge/forbidden', 'secret write', {}) })),
    })
    const { rerender } = render(<QuestionMode text="billing" port={remote} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(await screen.findByText('billing excerpt')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save as page' }))
    expect((await screen.findByRole('alert')).textContent).toContain('The page cannot be created.')
    expect(screen.getByText('billing excerpt')).toBeTruthy()
    expect(screen.queryByText('secret write')).toBeNull()
    const rejecting = port({ makeTask: vi.fn(async () => { throw new Error('task secret') }) })
    rerender(<QuestionMode text="billing" port={rejecting} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(await screen.findByText('billing excerpt')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Make task' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Could not finish. Try again.')
    expect(screen.queryByText('task secret')).toBeNull()
  })

  it('drops a late result when the text changes and aborts the request', async () => {
    let resolve: ((value: { ok: true; value: KnowledgeAnswer }) => void) | undefined
    let reject: ((error: Error) => void) | undefined
    const signal = { current: undefined as AbortSignal | undefined }
    const remote = port({
      ask: vi.fn((_request: unknown, next?: AbortSignal) => {
        signal.current = next
        return new Promise<RemoteResult<KnowledgeAnswer>>((ok, fail) => { resolve = ok; reject = fail })
      }),
    })
    const view = render(<QuestionMode text="billing" port={remote} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(screen.getByText('Asking')).toBeTruthy()
    view.rerender(<QuestionMode text="other" port={remote} t={t} />)
    expect(signal.current?.aborted).toBe(true)
    await act(async () => { resolve?.({ ok: true, value: answer }) })
    expect(screen.queryByText('billing excerpt')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    view.rerender(<QuestionMode text="third" port={remote} t={t} />)
    await act(async () => { reject?.(new Error('late secret')) })
    expect(screen.queryByText('late secret')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('ignores a save that finishes after the text changes', async () => {
    let resolve: ((value: { ok: true; value: { pageId: string } }) => void) | undefined
    let reject: ((error: Error) => void) | undefined
    const remote = port({
      saveAsPage: vi.fn(() => new Promise<RemoteResult<KnowledgeWriteResult>>((ok, fail) => { resolve = ok; reject = fail })),
    })
    const view = render(<QuestionMode text="billing" port={remote} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(await screen.findByText('billing excerpt')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save as page' }))
    view.rerender(<QuestionMode text="other" port={remote} t={t} />)
    await act(async () => { resolve?.({ ok: true, value: { pageId: 'saved' } }) })
    expect(screen.queryByText('Saved as a page.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(await screen.findByText('billing excerpt')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save as page' }))
    view.rerender(<QuestionMode text="later" port={remote} t={t} />)
    await act(async () => { reject?.(new Error('save secret')) })
    expect(screen.queryByText('save secret')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows an answer that has no citations', async () => {
    const remote = port({
      ask: vi.fn(async () => ({ ok: true as const, value: { ...answer, answer: '', citations: [] } })),
    })
    render(<QuestionMode text="billing" port={remote} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(await screen.findByRole('button', { name: 'Save as page' })).toBeTruthy()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('aborts an in-flight ask on unmount', () => {
    let signal: AbortSignal | undefined
    const remote = port({
      ask: vi.fn((_request: unknown, next?: AbortSignal) => {
        signal = next
        return new Promise<RemoteResult<KnowledgeAnswer>>(() => {})
      }),
    })
    const view = render(<QuestionMode text="billing" port={remote} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    view.unmount()
    expect(signal?.aborted).toBe(true)
  })
})

describe('browser entry', () => {
  it('registers the @ mode and renders the question panel through the palette', async () => {
    const ctx = new Context()
    const registered: { id: string; prefix: string; render: (view: { text: string; close: () => void }) => ReactElement }[] = []
    const remote = port()
    ctx.provide('locale', { register: () => () => {}, bind: () => t } as never)
    ctx.provide('commandPalette', {
      registerMode: (mode: { id: string; prefix: string; render: (view: { text: string; close: () => void }) => ReactElement }) => {
        registered.push(mode)
        return () => {}
      },
    } as never)
    let revision = 1
    const listeners = new Set<() => void>()
    let lease = new AbortController()
    let access = { signal: lease.signal, revision }
    const replacement = (): void => {
      access = { signal: lease.signal, revision: ++revision }
      for (const listener of listeners) listener()
    }
    ctx.provide('uiSpaceMemberAccess', {
      getSnapshot: () => access,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    })
    const unmount = vi.fn(async () => {})
    const mount = vi.fn(async () => unmount)
    ctx.provide('remote.knowledgePage', remote)
    ctx.provide('remote', { knowledgePage: remote, $mount: mount } as never)
    const fiber = ctx.plugin({ name: 'knowledge-client-test', apply })
    await fiber.await()
    expect(inject).toEqual(['locale', 'commandPalette', 'remote', 'uiSpaceMemberAccess'])
    expect(mount).toHaveBeenCalledOnce()
    expect(registered[0]).toMatchObject({ id: 'knowledge-question', prefix: '@' })
    const view = registered[0]?.render({ text: 'billing', close: () => {} })
    render(view)
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(await screen.findByText('billing excerpt')).toBeTruthy()
    act(() => { replacement() })
    expect(screen.queryByText('billing excerpt')).toBeNull()
    expect(screen.queryByRole('list')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(await screen.findByText('billing excerpt')).toBeTruthy()
    remote.ask = vi.fn(() => new Promise(() => {}))
    act(() => { replacement() })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    const pending = vi.mocked(remote.ask).mock.calls[0]?.[1]
    act(() => { lease.abort(); replacement() })
    expect(pending?.aborted).toBe(true)
    expect(screen.queryByText('billing excerpt')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ask' })).toBeNull()
    expect(screen.getByRole('status').textContent).toMatch(/sign in/i)
    act(() => { lease = new AbortController(); replacement() })
    expect(screen.getByRole('button', { name: 'Ask' })).toBeTruthy()
    await fiber.dispose()
    expect(unmount).toHaveBeenCalledOnce()
  })
})
