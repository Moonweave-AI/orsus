/** Session actions shared by the browser row and native Conversation header. */
import { useState, type ReactNode } from 'react'
import {
  Button, IconChevronLeftOutlineRegular, IconEllipsisOutlineRegular, Menu, Tooltip,
} from '@moonweaveai/cantilune-client-ui-primitives'
import type { NavigationDestination } from '@moonweaveai/cantilune-client-ui-layout/client'
import type {
  GlobalStandardProps, HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime,
} from '@moonweaveai/cantilune-client-ui-slots'
import type { ShortcutCatalogEntry } from '@moonweaveai/cantilune-client-shortcuts/client'
import type {
  ArchiveSessionInjected, ForkSessionInjected, MenuOpenState, PinSessionInjected, RenameSessionInjected, SessionIdInjected,
  SessionRowOwnerProps,
} from '../contract/slots.ts'
import { ArchiveSessionMenuItem } from './ArchiveSession.tsx'
import { DeleteSessionMenuItem } from './DeleteSession.tsx'
import { ForkSessionMenuItem } from './ForkSession.tsx'
import { PinSessionMenuItem } from './PinSession.tsx'
import { RenameSessionMenuItem } from './RenameSession.tsx'
import { SessionIdMenuItem } from './SessionId.tsx'

/** Action shares used by the same menu entries as the Workspace row. */
export type ConversationSessionMenuInjected = PinSessionInjected & ArchiveSessionInjected & ForkSessionInjected
  & RenameSessionInjected & SessionIdInjected & {
    hooks: { shortcuts: HostObservable<readonly ShortcutCatalogEntry[]> }
    request: (row: SessionRowOwnerProps) => void
  }
type HeaderMenuProps = PropsRuntime<'conversation.session.header.utilities'>
  & PropsRenderSlots<'conversation.session.header.menu.item'>
  & PropsLocale<'workspace'>
  & InjectFace<ConversationSessionMenuInjected>

/** Present the same authorized actions available on the Session browser row, plus header menu contributions.
 * @param props - current Session, locale, child slot renderer, and shared menu entries.
 * @returns Session action menu.
 */
export function ConversationSessionMenu(props: HeaderMenuProps) {
  const { sessionId, useSessions, renderSlot } = props
  const title = useSessions(sessions => sessions.byId[sessionId]?.displayTitle) ?? ''
  return <SessionActionsMenu
    {...props}
    displayTitle={title}
    renderExtraItems={state => renderSlot('conversation.session.header.menu.item', { sessionId, displayTitle: title }, { hookContext: state })}
  />
}

type ActionsMenuProps = GlobalStandardProps & PropsLocale<'workspace'>
  & InjectFace<ConversationSessionMenuInjected> & SessionRowOwnerProps
  & { readonly renderExtraItems?: (state: MenuOpenState) => ReactNode }

/** Render the native Session actions at a row or header anchor.
 * @param props - Session identity, locale, authorized operations, and optional extra menu items.
 * @returns Session actions menu.
 */
export function SessionActionsMenu(props: ActionsMenuProps) {
  const { displayTitle, t, renderExtraItems } = props
  const state = useState(false)
  const [open, setOpen] = state
  const label = t('actions.session.aria', { name: displayTitle || t('session.untitled') })
  const row = { ...props, useMenuOpenState: () => state }
  return <Menu open={open} align="end" portal onClose={() => { setOpen(false) }} anchor={(
    <Button variant="ghost" size="sm" aria-label={label} aria-haspopup="menu"
      icon={<IconEllipsisOutlineRegular />} onClick={() => { setOpen(value => !value) }} />
  )}>
    <PinSessionMenuItem {...row} />
    <RenameSessionMenuItem {...row} />
    <ForkSessionMenuItem {...row} />
    <ArchiveSessionMenuItem {...row} />
    <SessionIdMenuItem {...row} />
    {renderExtraItems?.(state)}
    <DeleteSessionMenuItem {...row} />
  </Menu>
}

/** Dynamic source and its authorized restoration command. */
export interface ConversationSourceInjected {
  hooks: { conversationSource: HostObservable<NavigationDestination | undefined> }
  returnToSource: () => Promise<void>
}

type SourceProps = PropsRuntime<'conversation.header.leading'> & PropsLocale<'workspace'>
  & InjectFace<ConversationSourceInjected>

/** Show a compact return control while viewing a Session opened from a domain.
 * @param props - source, restore command, and locale.
 * @returns Contextual return button or null for an ordinary Session.
 */
export function ConversationSource({ useConversationSource, returnToSource, t }: SourceProps) {
  const source = useConversationSource(value => value)
  if (source === undefined) return null
  const label = t('session.returnTo', { source: source.label })
  return <Tooltip label={label} portal>
    <Button variant="ghost" size="sm" aria-label={label} icon={<IconChevronLeftOutlineRegular size={16} />}
      onClick={() => { void returnToSource() }} />
  </Tooltip>
}
