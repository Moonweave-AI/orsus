/** Turn-tail entry that lists the apps a completed Turn received. */
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import { McpApp, type McpAppActions } from './McpApp.tsx'
import { appsForClosing } from './node.ts'
import type { NS } from './locales.ts'

/** Host actions bound to a Session by the plugin. */
export interface McpAppsInjected {
  /**
   * Bind app actions to one Session.
   * @param sessionId - Session the chat displays.
   * @returns load and tool-call actions for that Session.
   */
  actionsFor(sessionId: PropsRuntime<'conversation.chat.turnTail'>['sessionId']): McpAppActions
}

/**
 * Render the closing Turn's apps.
 * @param props - closing Turn, Session identity, injected actions, and localized copy.
 * @returns one card per app, or null when the Turn received none.
 */
export function McpAppsTail(props: PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<typeof NS> & InjectFace<McpAppsInjected>) {
  const apps = appsForClosing(props)
  if (apps.length === 0) return null
  const actions = props.actionsFor(props.sessionId)
  return <>{apps.map(entry => <McpApp key={`${entry.callId}:${entry.uri}`} entry={entry} actions={actions} t={props.t} />)}</>
}
