// @vitest-environment jsdom
/** What renders while a reply streams and while the person types: neither may reach the header or composer entries. */
import './control-row-dom.ts'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup } from '@testing-library/react'
import { Profiler } from 'react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import type { ISession } from '@moonweaveai/orsus-api-session-controller/client'
import type { PropsRenderSlots } from '@moonweaveai/orsus-client-ui-slots'
import { SlotTestRuntime, stubConfigForm } from '@moonweaveai/orsus-client-test-runtime'
import { LlmAttemptId } from '@moonweaveai/orsus-llm/brand'
import { SessionSeq, type SessionId } from '@moonweaveai/orsus-session/types'
import type { WorkspaceId } from '@moonweaveai/orsus-workspace/types'
import { InputHub } from '../src/client/input/hub.ts'
import { apply, inject, type UiConversation } from '@moonweaveai/orsus-client-ui-conversation/client'

Range.prototype.getBoundingClientRect = () => ({
  top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}),
})

const SID = 's1' as SessionId
/** Entry slots around the header and the composer; none of them shows the streamed text or the draft. */
const PROBED = [
  'conversation.session.header.actions', 'conversation.session.header.utilities',
  'conversation.input.left', 'conversation.input.right', 'conversation.composer.dock',
] as const

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const commits = vi.fn()

function AppRoot({ renderSlot }: PropsRenderSlots<'main'>) {
  return <Profiler id="app" onRender={commits}>{renderSlot('main', {}, { entryKey: 'conversation' })}</Profiler>
}

/** A view whose snapshot a streamed piece replaces, as the transcript's does. */
function followStream(runtime: SlotTestRuntime): void {
  const uiConversation = runtime.ctx.get('uiConversation') as UiConversation
  uiConversation.events.register({
    kind: 'render-probe',
    target: 'render-probe',
    match: event => event.type === 'assistant/live-chunk' ? { id: 'reply', role: 'start' } : null,
    start: () => 0,
    update: () => 1,
    publication: () => 'animation-frame',
    buildViewNode: context => ({ key: context.key, kind: 'render-probe', id: context.id, target: 'render-probe', data: context.state }),
  })
  uiConversation.views.register({ target: 'render-probe', create: () => ({ empty: 0, replace: () => 1, apply: () => 2 }) })
  const binding = runtime.sessions.binding(SID)
  if (binding === undefined) throw new Error('expected Session binding')
  uiConversation.binding(binding).activate('render-probe')
}

async function bench() {
  const runtime = await SlotTestRuntime.create()
  const reference = { current: undefined as ReturnType<typeof runtime.sessions.retain> | undefined }
  const openSession = (id: SessionId): void => { reference.current = runtime.sessions.retain(id, { source: 'mainView' }) }
  runtime.ctx.provide('uiWorkspace', {
    openWorkspace: vi.fn(async (_workspaceId: WorkspaceId, _beforeOpen: (id: SessionId) => void) => {}),
    openSession,
  } as never)
  runtime.ctx.provide('configForms', { developerTools: { enabled: createSnapshotStore(true) }, get: () => stubConfigForm().scope } as never)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  await runtime.sessions.add({
    id: SID,
    summary: { title: 'S', displayTitle: 'S', cwd: '/proj' },
    session: { loadOlder: vi.fn<ISession['loadOlder']>(), prompt: vi.fn<ISession['prompt']>() },
  })
  openSession(SID)
  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } }, AppRoot)
  await runtime.mount({ inject: [...inject], apply })
  const renders = vi.fn<(name: string) => void>()
  await act(async () => {
    for (const name of PROBED) {
      runtime.slots.register({ name, id: 'probe' } as never, () => {
        renders(name)
        return null
      })
    }
  })
  const view = runtime.renderRoot()
  await runtime.flush()
  return { runtime, renders, view }
}

/** Two frames pass, which is one conversation publication of a streamed piece. */
async function frames(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => { requestAnimationFrame(() => { requestAnimationFrame(() => { resolve() }) }) })
    })
  })
}

describe('render scope', () => {
  it('commits nothing for a streamed piece that no mounted view shows', async () => {
    const { runtime, renders } = await bench()
    await act(async () => { followStream(runtime) })
    await frames()
    const published = vi.fn()
    const uiConversation = runtime.ctx.get('uiConversation') as UiConversation
    uiConversation.binding(runtime.sessions.binding(SID)!).snapshot.subscribe(published)
    expect(new Set(renders.mock.calls.map(call => call[0]))).toEqual(new Set(PROBED))
    renders.mockClear()
    commits.mockClear()

    for (const [index, text] of ['one ', 'two ', 'three'].entries()) {
      await runtime.sessions.appendEvent(SID, {
        type: 'transient',
        event: {
          type: 'assistant/live-chunk', seq: SessionSeq(index + 1), time: index + 1,
          data: { attemptId: LlmAttemptId('a'), turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text } },
        },
      })
      await frames()
    }

    expect(published).toHaveBeenCalled()
    expect(renders.mock.calls).toEqual([])
    expect(commits).not.toHaveBeenCalled()
    await runtime.dispose()
  })

  it('renders no header or composer entry for a keystroke', async () => {
    const { runtime, renders, view } = await bench()
    const conversation = runtime.ctx.get('conversation') as { input: unknown }
    const shell = (conversation.input as InputHub).shell(SID)
    // The first character turns the send button on; what follows only changes the text.
    await act(async () => { shell.setDraft('a') })
    renders.mockClear()

    for (const draft of ['ab', 'abc', 'abcd']) await act(async () => { shell.setDraft(draft) })

    expect(view.container.querySelector('[data-composer-input]')?.textContent).toBe('abcd')
    expect(renders.mock.calls).toEqual([])
    await runtime.dispose()
  })
})
