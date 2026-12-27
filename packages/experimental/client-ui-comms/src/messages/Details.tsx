import { useState, type ReactNode } from 'react'
import { BellOff, Crown, EyeOff, LogOut } from 'lucide-react'
import {
  EntityRichText, IconCloseOutlineRegular, IconEditOutlineRegular, IconEllipsisOutlineRegular,
  IconLinkOutlineRegular, IconMessagesOutlineRegular, IconPanelRightCloseOutlineRegular, IconPinOutlineRegular, IconPlusOutlineRegular,
  IconSearchOutlineRegular, IconShieldOutlineRegular, Menu, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import { Badge, Button, IconButton } from './ui.ts'
import type { MessagesT } from './types.ts'
import type { GroupEntity, MessageEntity } from './entities.ts'
import type { SessionEntity } from '../kinds.ts'
import { MAX_MEMBERS, dmPeer, leadOf, personText, type Directory } from './model.ts'
import { PersonAvatar } from './Faces.tsx'
import { ActivityLog } from './Flows.tsx'
import type { ActivityEntry } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import css from './Messages.module.css'

/** Props of {@link Details}. */
export interface DetailsProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly group: GroupEntity
  /** Pinned, undeleted messages of the conversation. */
  readonly pins: readonly MessageEntity[]
  /** Set while the add-member view covers the panel. */
  readonly hidden?: boolean
  readonly onClose: () => void
  readonly onEditOutcome: () => void
  readonly onInvite: () => void
  readonly onMakeLead: (id: string) => void
  readonly onRemove: (id: string) => void
  readonly onUnpin: (message: MessageEntity) => void
  readonly onLeave: () => void
  /** Opens the search bar of the conversation. */
  readonly onSearch: () => void
  /** Mute or unmute the conversation for the viewer. */
  /** The member is a viewer of the Space: every change here is off. */
  readonly viewer?: boolean | undefined
  readonly onMute: (muted: boolean) => void
  /** Hide or unhide the conversation for the viewer. */
  readonly onClear?: (() => void) | undefined
  readonly onHide: (hidden: boolean) => void
  /** Work sessions of the conversation's agents that are not closed. */
  readonly sessions: readonly SessionEntity[]
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
  /** Opens a surface of the peer agent's own computer; absent when the Environment tab is not installed. */
  readonly openComputer?: ((residentId: string, surface: ComputerSurface) => Promise<string | undefined>) | undefined
  /** Permission control of the conversation's agents. */
  readonly permissionControl?: ReactNode | undefined
  /** Opens the WeChat and QQ bridge configuration, when a destination exists. */
  readonly onConfigureSources?: (() => void) | undefined
  /** Opens the WeChat page; the configuration button then names QQ only. */
  readonly onOpenWeChat?: (() => void) | undefined
  /** Agents of the group whose request waits for the viewer. */
  readonly waiting?: readonly string[] | undefined
  /** Reads the group's recorded changes; the section is left out when the history cannot be read. */
  readonly loadActivity?: ((groupId: string) => Promise<readonly ActivityEntry[] | undefined>) | undefined
}

/** What a person can open on an agent's computer. */
export type ComputerSurface = 'desktop' | 'browser' | 'terminal' | 'files'

const COMPUTER_SURFACES: readonly ComputerSurface[] = ['desktop', 'browser', 'terminal', 'files']

/** The "Open computer" button of the agent in a direct message, with the state of its computer. */
function ComputerSection({ t, agentId, state, open }: {
  readonly t: MessagesT
  readonly agentId: string
  readonly state: 'running' | 'stopped' | 'none'
  readonly open: NonNullable<DetailsProps['openComputer']>
}) {
  const [menu, setMenu] = useState(false)
  const [refused, setRefused] = useState<string>()
  return (
    <section>
      <Menu open={menu} onClose={() => { setMenu(false) }}
        items={COMPUTER_SURFACES.map(id => ({ id, label: t(`computer.${id}`) }))}
        onSelect={(id) => {
          setMenu(false)
          setRefused(undefined)
          const surface = COMPUTER_SURFACES.find(entry => entry === id)
          if (surface !== undefined) {
            void open(agentId, surface).then(setRefused, () => { setRefused(t('cannotReachTheWorkspaceTry')) })
          }
        }}
        anchor={(
          <Button size="sm" variant="secondary" aria-expanded={menu} data-computer-button={agentId}
            onClick={() => { setMenu(!menu) }}>
            {t('computer.open')} · {t(`computer.state.${state}`)}
          </Button>
        )} />
      {refused !== undefined && <p role="alert" className={css.caption}>{refused}</p>}
    </section>
  )
}

/** Status dot and label of a linked work session. */
const SESSION_TONES = { running: 'info', waiting: 'warning', idle: 'neutral', closed: 'neutral' } as const
const SESSION_LABELS = { running: 'sessionRunning', waiting: 'sessionWaiting', idle: 'sessionIdle', closed: 'sessionClosed' } as const

/**
 * Details panel: outcome and members of a group, or the peer of a direct message, then pins, linked work sessions,
 * permissions and the viewer's actions on the conversation.
 * @param props - conversation, pins and callbacks.
 * @returns the panel.
 */
export function Details(props: DetailsProps) {
  const {
    t, dir, self, group, pins, hidden, onClose, onEditOutcome, onInvite, onMakeLead, onRemove, onUnpin, onLeave,
    onSearch, onMute, onHide, onClear, viewer, sessions, onOpenSession, permissionControl, onConfigureSources, onOpenWeChat,
    waiting = [], loadActivity, openComputer,
  } = props
  const dock = kit.usePanelDock()
  const isGroup = group.kind === 'group'
  const peer = dmPeer(group, self)
  const person = peer === undefined ? undefined : dir.person(peer)
  const model = !isGroup && person?.kind === 'agent' ? personText(person, 'model') : ''
  const maxMembers = group.maxMembers ?? MAX_MEMBERS
  const full = group.members.length >= maxMembers
  const lead = leadOf(group)
  const agentCount = group.members.filter(id => !dir.human(id)).length
  const [menuFor, setMenuFor] = useState<string | undefined>(undefined)
  return (
    <aside className={css.det} hidden={hidden} aria-label={t('details')}>
      <div className={css.detHead}>
        <span className={css.grow}>{isGroup ? t('groupDetails') : t('details')}</span>
        {dock !== null && (
          <IconButton icon={dock.docked ? IconPanelRightCloseOutlineRegular : IconPinOutlineRegular}
            label={dock.docked ? t('unpinPanel') : t('pinPanel')} onClick={dock.toggle} />
        )}
        <IconButton icon={IconCloseOutlineRegular} label={t('close')} onClick={onClose} />
      </div>
      {isGroup
        ? (
          <section>
            <h3>
              {t('outcome')}<span className={css.grow} />
              {viewer !== true && <IconButton icon={IconEditOutlineRegular} label={t('editOutcome')} size="xs" onClick={onEditOutcome} />}
            </h3>
            <p className={`${css.uiReg} ${css.c1}`} style={{ lineHeight: '20px', margin: 0, overflowWrap: 'anywhere' }}>
              {group.outcome !== undefined && group.outcome !== ''
                ? <EntityRichText text={group.outcome} />
                : <span className={css.c3}>{t('noOutcomeYetUseThe')}</span>}
            </p>
          </section>
        )
        : person?.kind === 'agent' && peer !== undefined
          ? (
            <section>
              <div className={css.mrow}>
                <PersonAvatar dir={dir} id={peer} size={44} />
                <span className={`${css.grow} ${css.col}`}>
                  <span className={`${css.nm} ${css.row} ${css.gap1}`}>
                    {dir.name(peer)}
                    <Badge>{t('agent')}</Badge>
                  </span>
                </span>
              </div>
            </section>
          )
          : (
            <section>
              <h3>{t('member')}</h3>
              <div className={css.props}>
                <span className={css.c3}>{t('name')}</span><span>{peer === undefined ? '' : dir.name(peer)}</span>
                <span className={css.c3}>{t('type')}</span>
                <span>{t('member')}</span>
              </div>
            </section>
          )}
      {!isGroup && person?.kind === 'agent' && person.status !== 'retired' && openComputer !== undefined
        && (personText(person, 'computer') !== '' || (person.environment?.mode ?? 'own') === 'own')
        && <ComputerSection key={person.id} t={t} agentId={person.id} open={openComputer}
          state={personText(person, 'computer') === 'running' ? 'running' : personText(person, 'computer') === '' ? 'none' : 'stopped'} />}
      {model !== '' && (
        <section className={css.props}>
          <span className={css.c3}>{t('agentModel')}</span>
          <span>{model}</span>
        </section>
      )}
      {isGroup && (
        <section>
          <h3>
            {t('members')}<span className={css.c4}>{group.members.length}/{maxMembers}</span><span className={css.grow} />
            {viewer !== true && (
              <span data-add-member style={{ display: 'contents' }}>
                <IconButton icon={IconPlusOutlineRegular} size="xs" disabled={full} onClick={onInvite}
                  label={full ? t('fullRemoveOneFirst') : t('addMember')} />
              </span>
            )}
          </h3>
          {/* The viewer comes last, so the other members keep their places; leaving is in the group settings. */}
          {[...group.members.filter(id => id !== self), ...group.members.filter(id => id === self)].map((id) => {
            const isLead = lead === id || group.humanLead === id
            const lastAgent = agentCount <= 1 && !dir.human(id)
            return (
              <div className={css.mrow} key={id}>
                <PersonAvatar dir={dir} id={id} size={28} presence={waiting.includes(id)} />
                <span className={`${css.grow} ${css.col}`} style={{ minWidth: 0 }}>
                  <span className={`${css.nm} ${css.row} ${css.gap1}`} style={{ minWidth: 0 }}>
                    <span className={css.trunc}>{dir.name(id)}</span>
                    {isLead && <Badge><Crown size={12} aria-hidden="true" />{t('lead2')}</Badge>}
                    {id === self && <span className={`${css.c3} ${css.caption}`}>{t('you2')}</span>}
                  </span>
                  <span className={`${css.rl} ${css.trunc}`}>
                    {[personText(dir.person(id), 'title'), waiting.includes(id) ? t('waitingForYou') : '']
                      .filter(part => part !== '').join(' · ') || (dir.human(id) ? t('member') : t('agent'))}
                  </span>
                </span>
                {viewer !== true && id !== self && (
                  <span className={css.macts}>
                    <Menu open={menuFor === id} onClose={() => { setMenuFor(undefined) }} align="end"
                      items={[
                        { id: 'lead', label: t('makeLead'), disabled: isLead || dir.human(id) },
                        { id: 'remove', label: t('removeFromGroup'), danger: true, disabled: lastAgent },
                      ]}
                      onSelect={(action) => { setMenuFor(undefined); if (action === 'lead') onMakeLead(id); else onRemove(id) }}
                      anchor={(
                        <IconButton icon={IconEllipsisOutlineRegular} size="xs" aria-expanded={menuFor === id}
                          label={t('actionsFor', { p1: dir.name(id) })} onClick={() => { setMenuFor(menuFor === id ? undefined : id) }} />
                      )} />
                  </span>
                )}
              </div>
            )
          })}
        </section>
      )}
      {isGroup && (
        <section>
          <h3>{t('pinned')}<span className={css.c4}>{pins.length}</span></h3>
          {pins.length === 0 && (
            <p className={`${css.caption} ${css.c3}`}>{t('pinAMessageFromIts')}</p>
          )}
          {pins.map(pin => (
            <div className={css.mrow} key={pin.id} style={{ height: 36 }}>
              <IconPinOutlineRegular size={14} />
              <span className={`${css.grow} ${css.caption} ${css.c1} ${css.trunc}`}>
                {dir.name(pin.from)}: <EntityRichText text={pin.text} />
              </span>
              <span className={css.macts}>
                {viewer !== true && <IconButton icon={IconCloseOutlineRegular} label={t('unpin')} size="xs" onClick={() => { onUnpin(pin) }} />}
              </span>
            </div>
          ))}
        </section>
      )}
      {isGroup && loadActivity !== undefined && (
        <section>
          <h3>{t('activityLog')}</h3>
          <ActivityLog t={t} dir={dir} groupId={group.id} load={loadActivity} />
        </section>
      )}
      <section>
        <h3>{t('linkedWorkSessions')}<span className={css.c4}>{sessions.length}</span></h3>
        {sessions.length === 0 && <p className={`${css.caption} ${css.c3}`}>{t('noActiveSessions')}</p>}
        {sessions.map(session => (
          <button type="button" className={`${css.mrow} ${css.sessionRow}`} key={session.id}
            disabled={onOpenSession === undefined || session.sessionId === undefined}
            // Disabled unless there is both a Session and a way to open it.
            onClick={() => { (onOpenSession as (sessionId: string) => void)(session.sessionId as string) }}>
            <PersonAvatar dir={dir} id={session.agent} size={24} presence={false} />
            <span className={`${css.grow} ${css.col}`}>
              <span className={`${css.ui} ${css.c1} ${css.trunc}`}>{session.title}</span>
              <span className={`${css.row} ${css.gap2}`}>
                <span className={css.stat}>
                  <span className={css.dot} data-v={SESSION_TONES[session.status]} />{t(SESSION_LABELS[session.status])}
                </span>
                <span className={`${css.caption} ${css.c3}`}>{dir.name(session.agent)}</span>
              </span>
            </span>
          </button>
        ))}
      </section>
      {permissionControl !== undefined && (
        <section>
          <h3>{t('permissions')}</h3>
          <div className={css.detPerm}>{permissionControl}</div>
        </section>
      )}
      {isGroup && (
        <section>
          <div className={css.detNote}>
            <IconShieldOutlineRegular size={14} />
            <span>{t('approvalsAreDecidedInThe')}</span>
          </div>
        </section>
      )}
      <section className={css.detFoot}>
        <Button variant="ghost" size="sm" icon={<IconSearchOutlineRegular size={16} />} onClick={onSearch}>
          {t('searchThisConversation')}
        </Button>
        {viewer !== true && (
          <>
            <Button variant="ghost" size="sm" icon={<BellOff size={16} aria-hidden="true" />} onClick={() => { onMute(!group.muted) }}>
              {group.muted ? t('mutedUnmute') : t('muteNotifications')}
            </Button>
            <Button variant="ghost" size="sm" icon={<EyeOff size={16} aria-hidden="true" />} onClick={() => { onHide(group.sec !== 'hidden') }}>
              {group.sec === 'hidden' ? t('unhideConversation') : t('hideConversation')}
            </Button>
            {onClear !== undefined && (
              <Button variant="danger-text" size="sm" onClick={onClear}>{t('clearHistory')}</Button>
            )}
            {onOpenWeChat !== undefined && (
              <Button variant="ghost" size="sm" icon={<IconMessagesOutlineRegular size={16} />} onClick={onOpenWeChat}>
                {t('openWeChat')}
              </Button>
            )}
            {onConfigureSources !== undefined && (
              <Button variant="ghost" size="sm" icon={<IconLinkOutlineRegular size={16} />} onClick={onConfigureSources}>
                {onOpenWeChat === undefined ? t('configureWeChatQQ') : t('configureQQ')}
              </Button>
            )}
          </>
        )}
        {viewer !== true && isGroup && !group.readOnly && (
          <Button variant="danger-text" size="sm" icon={<LogOut size={16} aria-hidden="true" />} onClick={onLeave}>
            {t('leaveGroup')}
          </Button>
        )}
      </section>
    </aside>
  )
}
