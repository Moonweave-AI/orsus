/** Source-safe Agent Teams browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-session-controller/client'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type {} from '@moonweaveai/dsh-client-ui-conversation/client'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-workspace/client'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { TeamPanel, type TeamPanelInjected } from './TeamPanel.tsx'
import { en, NS, zh, type TeamKey } from './locales.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Agent Teams roster and task-board copy. */
    'agent-team': TeamKey
  }
}

/** The slice of the command palette service this plugin contributes to. */
interface TeamPalette {
  registerProvider(provider: () => readonly {
    readonly id: string
    readonly title: string
    readonly section: 'commands'
    readonly keywords: readonly string[]
    onSelect(): void
  }[]): () => void
}

/** Required browser services for navigation, slots, and localized copy. */
export const inject = ['sessions', 'uiWorkspace', 'slots', 'locale']

/**
 * Register the Team locale dictionaries and the team panel host.
 * The panel reads the Lead Session's `agentTeam` projection from the shared
 * Session store; this registration performs no Team RPC.
 * @param ctx - Client Context carrying the injected navigation, locale, slot, and Session services.
 */
export function registerAgentTeamUi(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-agent-team: dictionaries')
  const t = ctx.locale.bind(NS)
  const sessions = ctx.sessions
  const leadSessionId = (sessionId: SessionId): SessionId => {
    const address = sessions.binding(sessionId)?.session.getSnapshot().subagent?.address
    return address?.parentSessionId ?? sessionId
  }

  const open = createSnapshotStore(false)
  const actions: TeamPanelInjected = {
    hooks: { open },
    setOpen: (value) => { open.set(value) },
    openTeammate(sessionId: SessionId, childSessionId: SessionId): void {
      const parentSessionId = leadSessionId(sessionId)
      if ((sessions.retainInfo(sessionId).getSnapshot().retainedBy.mainView ?? 0) === 0) return
      if (childSessionId === parentSessionId) {
        ctx.uiWorkspace.openSession(parentSessionId)
        return
      }
      ctx.uiWorkspace.openSession({
        parentSessionId,
        childSessionId,
        mode: 'continuable',
      })
    },
  }

  ctx.slots.inject(
    'conversation.session.header.actions',
    () => ctx.slots.register({
      name: 'conversation.session.header.actions',
      id: 'agent-team',
      order: -20,
      locale: NS,
      inject: () => actions,
    }, TeamPanel),
  )
  // The panel has no header button: the palette is its entry point.
  ctx.inject(['commandPalette'], (scope) => {
    const palette = scope.get('commandPalette') as TeamPalette
    scope.effect(() => palette.registerProvider(() => [{
      id: 'command:agent-team', title: t('trigger'), section: 'commands',
      keywords: ['team', 'agents', 'teammates'], onSelect: () => { open.set(true) },
    }]), 'client-ui-agent-team: palette entry')
  })
}
