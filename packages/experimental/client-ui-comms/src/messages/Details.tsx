import { useState, type ReactNode } from 'react'
import {
  EntityRichText, IconCloseOutlineRegular, IconEditOutlineRegular, IconEllipsisOutlineRegular,
  IconPinOutlineRegular, IconPlusOutlineRegular, IconRightUpOutlineRegular, IconShieldOutlineRegular, Menu,
} from '@moonweaveai/orsus-client-ui-primitives'
import { Badge, Button, IconButton } from './ui.ts'
import type { MessagesT } from './types.ts'
import type { GroupEntity, MessageEntity } from './entities.ts'
import { MAX_MEMBERS, dmPeer, leadOf, type Directory } from './model.ts'
import { PersonAvatar } from './Faces.tsx'
import css from './Messages.module.css'

const AGENT_PRESENCE_BRIDGE = Symbol.for('orsus.agentPresencePanel')

type AgentPresenceBridgeRenderer = (params: {
  readonly agentId: string
  readonly agentName: string
  readonly dmChannelId?: string | undefined
  readonly onClose?: (() => void) | undefined
}) => ReactNode

function renderAgentPresenceBridge(params: {
  readonly agentId: string
  readonly agentName: string
  readonly dmChannelId: string
  readonly onClose: () => void
}): ReactNode | undefined {
  const host = globalThis as Record<symbol, AgentPresenceBridgeRenderer | undefined>
  const renderPanel = host[AGENT_PRESENCE_BRIDGE]
  if (typeof renderPanel !== 'function') return undefined
  return renderPanel(params)
}

/** Props of {@link Details}. */
export interface DetailsProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly group: GroupEntity
  /** Pinned, undeleted messages of the conversation. */
  readonly pins: readonly MessageEntity[]
  readonly onClose: () => void
  readonly onEditOutcome: () => void
  readonly onInvite: () => void
  readonly onMakeLead: (id: string) => void
  readonly onRemove: (id: string) => void
  readonly onUnpin: (message: MessageEntity) => void
  readonly onLeave: () => void
}

/**
 * Details panel: outcome and members of a group, or the peer of a direct message, plus pins and the leave action.
 * @param props - conversation, pins and callbacks.
 * @returns the panel.
 */
export function Details(props: DetailsProps) {
  const { t, dir, self, group, pins, onClose, onEditOutcome, onInvite, onMakeLead, onRemove, onUnpin, onLeave } = props
  const isGroup = group.kind === 'group'
  const peer = dmPeer(group, self)
  const person = peer === undefined ? undefined : dir.person(peer)
  const maxMembers = group.maxMembers ?? MAX_MEMBERS
  const full = group.members.length >= maxMembers
  const lead = leadOf(group)
  const agentCount = group.members.filter(id => !dir.human(id)).length
  const [menuFor, setMenuFor] = useState<string | undefined>(undefined)
  return (
    <aside className={css.det} aria-label={t('details')}>
      <div className={css.detHead}>
        <span className={css.grow}>{isGroup ? t('groupDetails') : t('details')}</span>
        <IconButton icon={IconCloseOutlineRegular} label={t('close')} onClick={onClose} />
      </div>
      {isGroup
        ? (
          <section>
            <h3>
              {t('outcome')}<span className={css.grow} />
              <IconButton icon={IconEditOutlineRegular} label={t('editOutcome')} size="xs" onClick={onEditOutcome} />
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
            renderAgentPresenceBridge({
              agentId: peer,
              agentName: dir.name(peer),
              dmChannelId: group.id,
              onClose,
            }) ?? (
              <section data-agent-presence-fallback={peer}>
                <div className={css.mrow}>
                  <PersonAvatar dir={dir} id={peer} size={44} />
                  <span className={`${css.grow} ${css.col}`}>
                    <span className={`${css.nm} ${css.row} ${css.gap1}`}>
                      {dir.name(peer)}
                      <Badge v="accent">{t('agent')}</Badge>
                    </span>
                  </span>
                </div>
              </section>
            )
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
      {isGroup && (
        <section>
          <h3>
            {t('members')}<span className={`${css.tnum} ${css.c4}`}>{group.members.length}/{maxMembers}</span><span className={css.grow} />
            <IconButton icon={IconPlusOutlineRegular} size="xs" disabled={full} onClick={onInvite}
              label={full ? t('fullRemoveOneFirst') : t('addMember')} />
          </h3>
          {group.members.map((id) => {
            const isLead = lead === id || group.humanLead === id
            const lastAgent = agentCount <= 1 && !dir.human(id)
            return (
              <div className={css.mrow} key={id}>
                <PersonAvatar dir={dir} id={id} size={28} />
                <span className={`${css.grow} ${css.col}`} style={{ minWidth: 0 }}>
                  <span className={`${css.nm} ${css.row} ${css.gap1}`} style={{ minWidth: 0 }}>
                    <span className={css.trunc}>{dir.name(id)}</span>{isLead && <Badge v="accent">{t('lead2')}</Badge>}
                    {id === self && <span className={`${css.c3} ${css.caption}`}>{t('you2')}</span>}
                  </span>
                  <span className={`${css.rl} ${css.trunc}`}>{dir.human(id) ? t('member') : t('agent')}</span>
                </span>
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
              </div>
            )
          })}
        </section>
      )}
      {isGroup && (
        <section>
          <h3>{t('pinned')}<span className={`${css.tnum} ${css.c4}`}>{pins.length}</span></h3>
          {pins.length === 0 && (
            <p className={`${css.caption} ${css.c3}`}>{t('pinAMessageFromIts')}</p>
          )}
          {pins.map(pin => (
            <div className={css.mrow} key={pin.id} style={{ height: 36 }}>
              <IconPinOutlineRegular size={13} />
              <span className={`${css.grow} ${css.caption} ${css.c1} ${css.trunc}`}>
                {dir.name(pin.from)}: <EntityRichText text={pin.text} />
              </span>
              <span className={css.macts}>
                <IconButton icon={IconCloseOutlineRegular} label={t('unpin')} size="xs" onClick={() => { onUnpin(pin) }} />
              </span>
            </div>
          ))}
        </section>
      )}
      {isGroup && (
        <section>
          <div className={`${css.row} ${css.gap2} ${css.caption} ${css.c2}`} style={{ alignItems: 'flex-start' }}>
            <IconShieldOutlineRegular size={14} />
            <span>{t('approvalsAreDecidedInThe')}</span>
          </div>
        </section>
      )}
      {isGroup && (
        <section className={css.detFoot}>
          <Button variant="danger-text" size="sm" icon={<IconRightUpOutlineRegular size={16} />} style={{ justifyContent: 'flex-start' }} onClick={onLeave}>
            {t('leaveGroup')}
          </Button>
        </section>
      )}
    </aside>
  )
}
