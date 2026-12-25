// @vitest-environment jsdom
/**
 * Integration tests verifying interactive rich-widget follow-up actions wire
 * through ChatView -> MarkdownDelegateProvider -> Conversation composer draft.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime, stubConfigForm, usePinnedBrowserLanguages } from '@moonweaveai/orsus-client-test-runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { WorkspaceId } from '@moonweaveai/orsus-workspace/types'
import {
  apply as applyConversation,
  inject as injectConversation,
} from '@moonweaveai/orsus-client-ui-conversation/client'
import {
  apply as applyChat,
  inject as injectChat,
  type ChatViewInjected,
} from '@moonweaveai/orsus-client-ui-chat/client'
import { MarkdownDelegateProvider, IntelligentMarkdown, type MarkdownLabels } from '@moonweaveai/orsus-client-ui-primitives'
import { CHAT_SETTINGS_NAMESPACE, type ChatSettings } from '../src/chat-settings.ts'

usePinnedBrowserLanguages('en-US')

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const SID = 'action-session-1' as SessionId

const labels: MarkdownLabels = {
  code: { copyLabel: 'Copy', copiedLabel: 'Copied' },
  footnotes: 'Footnotes',
}

describe('Chat interactive follow-up action prompt wiring', () => {
  it('prefills and focuses the session composer draft when an interactive action button is clicked', async () => {
    const runtime = await SlotTestRuntime.create()
    try {
      const chatSettings = stubConfigForm<ChatSettings>()
      runtime.ctx.provide('configForms', {
        developerTools: { enabled: createSnapshotStore(true) },
        get: (id: string) => (id === CHAT_SETTINGS_NAMESPACE ? chatSettings.scope : stubConfigForm().scope),
      } as never)
      runtime.ctx.provide('layout', { closeRightbar: vi.fn(), openRightbar: vi.fn() } as never)
      runtime.ctx.provide('sidebarRight', { openResource: vi.fn(), openTab: vi.fn() } as never)
      runtime.ctx.provide('resources', { register: vi.fn(() => () => {}) } as never)
      runtime.remote.provideNamespaces({
        session: { openWorkspacePath: vi.fn(async () => ({ ok: true, value: { opened: true } })) },
      })
      const openSession = vi.fn<(id: SessionId) => void>()
      runtime.ctx.provide('uiWorkspace', {
        openWorkspace: vi.fn(async (_workspaceId: WorkspaceId, beforeOpen: (id: SessionId) => void) => {
          beforeOpen(SID)
          openSession(SID)
        }),
        openSession,
      } as never)
      await runtime.sessions.add({
        id: SID,
        summary: { title: 'Follow-Up Test', displayTitle: 'Follow-Up Test', cwd: '/proj' },
        session: {
          loadOlder: vi.fn(async () => {}),
          loadThrough: vi.fn(async () => {}),
          prompt: vi.fn(async () => ({ ok: true as const, value: { accepted: true as const } })),
          cancel: vi.fn(async () => ({ ok: true as const, value: { accepted: true as const } })),
        },
      })
      const reference = runtime.sessions.retain(SID)
      await reference.ready

      const locale = new LocaleRuntime(runtime.ctx)
      runtime.ctx.provide('locale', locale)
      runtime.slots.installLocale(locale)
      await runtime.root.declare({
        main: { kind: 'keyed', scope: 'root' },
        'settings.general.item': { kind: 'list', scope: 'root' },
      }, (_props: { renderSlot?: unknown }) => null)
      await runtime.mount({ inject: [...injectConversation], apply: applyConversation })
      await runtime.mount({ inject: [...injectChat], apply: applyChat })
      runtime.renderRoot()

      const viewEntry = runtime.slots.entries('conversation.view')[0]
      expect(viewEntry?.inject).toBeDefined()
      if (viewEntry?.inject === undefined) throw new Error('expected conversation.view inject')
      const injected = Reflect.apply(viewEntry.inject, undefined, [SID]) as ChatViewInjected
      expect(typeof injected.onActionPrompt).toBe('function')

      const input = runtime.ctx.conversation.input.for(reference.binding.ctx)
      const focusSpy = vi.spyOn(input, 'focus')

      const md = [
        '```ui',
        JSON.stringify({
          type: 'actions',
          items: [{ id: 'next', label: 'Generate test plan', prompt: 'Create a detailed test plan for phase 2' }],
        }),
        '```',
      ].join('\n')

      render(
        <MarkdownDelegateProvider onActionPrompt={injected.onActionPrompt}>
          <IntelligentMarkdown text={md} labels={labels} />
        </MarkdownDelegateProvider>,
      )

      fireEvent.click(screen.getByRole('button', { name: /Generate test plan/ }))
      expect(input.state.getSnapshot().draft).toBe('Create a detailed test plan for phase 2')
      expect(focusSpy).toHaveBeenCalledTimes(1)

      // Whitespace-only prompt does not overwrite the existing draft.
      injected.onActionPrompt?.('   ')
      expect(input.state.getSnapshot().draft).toBe('Create a detailed test plan for phase 2')

      // What the person typed stays, the prompt follows it, and a second press adds nothing.
      input.setDraft('My own words ')
      injected.onActionPrompt?.('Ship it')
      injected.onActionPrompt?.('Ship it')
      expect(input.state.getSnapshot().draft).toBe('My own words\n\nShip it')

      // A file named in the text stays a chip.
      const chip = { source: 'file', ref: 'src/a.ts', label: 'a.ts', clipboardText: '@src/a.ts', offset: 5, length: 9 }
      input.setDraft({ text: 'Read @src/a.ts ', references: [chip] })
      injected.onActionPrompt?.('Ship it')
      expect(input.state.getSnapshot().draft).toBe('Read @src/a.ts\n\nShip it')
      expect(input.state.getSnapshot().occurrences).toMatchObject([chip])
      input.setDraft('Create a detailed test plan for phase 2')

      // Once the Session is archived, a link drafts nothing.
      await runtime.workspaces.update((draft) => { draft.archivedSessionIds = [SID] })
      injected.onActionPrompt?.('Ship it')
      expect(input.state.getSnapshot().draft).toBe('Create a detailed test plan for phase 2')
    } finally {
      await runtime.dispose()
    }
  })
})
