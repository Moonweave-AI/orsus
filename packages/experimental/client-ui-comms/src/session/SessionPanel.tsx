/** Session chrome panel: header with title, agent, status and actions; checkpoints; and the allowance popover. */
import { useRef, useState, type ReactNode } from 'react'
import {
  IconBranchOutlineRegular, IconCloseOutlineRegular, IconEditOutlineRegular, IconPlayOutlineRegular, IconShieldOutlineRegular,
  lab, useDismissOnOutsidePointer,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { AllowanceEntity, CheckpointEntity, PersonEntity, SessionEntity } from '../kinds.ts'
import { CheckpointList, type CheckpointRequest } from './CheckpointList.tsx'
import type { GrantChoice } from './CapabilityRequests.tsx'
import type { SessionPluginItem } from './container.ts'
import { GrantsPopover, type PluginAccessLevel, type UnifiedPermissionMode } from './GrantsPopover.tsx'
import type { SessionTranslate } from './translate.ts'
import css from './SessionPanel.module.css'

/** Props of {@link SessionPanel}. */
export interface SessionPanelProps {
  /** The Session to show; absent renders the empty state. */
  readonly session: SessionEntity | undefined
  /** Checkpoints and branches of all Sessions; the panel keeps the ones of `session`. */
  readonly checkpoints: readonly CheckpointEntity[]
  /** Allowances of all agents; the panel keeps the active ones of the Session agent. */
  readonly allowances: readonly AllowanceEntity[]
  /** People, to name the agent and the creators of checkpoints. */
  readonly people: readonly PersonEntity[]
  /** Epoch milliseconds the remaining time of an hour allowance is measured from. */
  readonly now: number
  /** The data is still loading. */
  readonly loading?: boolean
  /** The data failed to load. */
  readonly error?: boolean
  /** The viewer may read but not change the Session. */
  readonly viewer?: boolean
  /** Translator of the Session chrome namespace. */
  readonly t: SessionTranslate
  /** Reload after an error. */
  readonly onRetry?: () => void
  /** Rename the Session. */
  readonly onRename: (title: string) => void
  /** End the Session. */
  readonly onClose: () => void
  /** Reopen an ended Session. */
  readonly onReopen: () => void
  /** Create a checkpoint, or a branch when `branch` is set. */
  readonly onCheckpoint: (request: CheckpointRequest) => void
  /** Ask to revert the files to the checkpoint with this id. */
  readonly onRevert: (id: string) => void
  /** Revoke the allowance with this id. */
  readonly onRevoke: (id: string) => void
  /** Grant a capability to the Session agent for a session or an hour. */
  readonly onGrant: (choice: GrantChoice) => void
  /** Active unified permission mode (`ask` / `auto` / `full`), when available. */
  readonly permissionMode?: UnifiedPermissionMode | undefined
  /** Switch the unified permission mode for the Session and bound agent. */
  readonly onSelectMode?: ((mode: UnifiedPermissionMode) => void) | undefined
  /** Bound agent's current per-capability/plugin permissions. */
  readonly agentPerms?: Readonly<Record<string, PluginAccessLevel>> | undefined
  /** Installed Customize plugins and connectors available to toggle. */
  readonly plugins?: readonly SessionPluginItem[] | undefined
  /** Update one capability or plugin access level for the bound agent. */
  readonly onSetAccess?: ((plugin: string, level: PluginAccessLevel) => void) | undefined
  /** Open the bound agent's full Permissions profile. */
  readonly onOpenAgentProfile?: (() => void) | undefined
}

const STATUS_TONE = { running: 'run', waiting: 'need', idle: 'idle', closed: 'closed' } as const

function statusLabel(t: SessionTranslate, status: SessionEntity['status']): string {
  switch (status) {
    case 'running': return t('running')
    case 'waiting': return t('needsApproval')
    case 'idle': return t('idle')
    case 'closed': return t('closed')
  }
}

function Loading({ t }: { readonly t: SessionTranslate }): ReactNode {
  return (
    <div className={css.loading} role="status" aria-busy="true" aria-label={t('loadingSession')}>
      <lab.Skeleton w="60%" h={16} />
      <lab.Skeleton w="40%" h={12} />
      <lab.SkeletonRows n={3} label={t('loadingCheckpoints')} />
    </div>
  )
}

function Header({ session, agent, viewer, allowances, t, onRename, onClose, onReopen, onGrants, grantsOpen }: {
  readonly session: SessionEntity
  readonly agent: string
  readonly viewer: boolean
  readonly allowances: number
  readonly t: SessionTranslate
  readonly onRename: (title: string) => void
  readonly onClose: () => void
  readonly onReopen: () => void
  readonly onGrants: () => void
  readonly grantsOpen: boolean
}): ReactNode {
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState('')
  const closed = session.status === 'closed'
  const commit = (): void => {
    const title = draft.trim()
    if (title !== '' && title !== session.title) onRename(title)
    setRenaming(false)
  }
  return (
    <header className={css.header}>
      <div className={css.headMain}>
        <div className={css.titleRow}>
          {renaming
            ? (
              <input className={css.title} autoFocus value={draft} aria-label={t('renameSession')}
                onChange={(event) => { setDraft(event.target.value) }} onBlur={() => { setRenaming(false) }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setRenaming(false)
                  if (event.key === 'Enter') commit()
                }} />
            )
            : (
              <button type="button" className={css.title} disabled={viewer} aria-label={t('renameSession')}
                onClick={() => { setDraft(session.title); setRenaming(true) }}>
                <span className={css.trunc}>{session.title}</span><IconEditOutlineRegular size={12} />
              </button>
            )}
          <span className={css.status} data-v={STATUS_TONE[session.status]}>
            <span className={css.statusDot} />{statusLabel(t, session.status)}
          </span>
        </div>
        <div className={css.meta}>
          <span>{t('agent')}</span><span className={css.sep2} /><span className={css.agent}>{agent}</span>
          <span className={css.sep2} /><span>{new Date(session.created).toLocaleDateString()}</span>
        </div>
      </div>
      <lab.IconButton icon={IconShieldOutlineRegular} label={t('allowances', { allowances })} pressed={grantsOpen}
        aria-expanded={grantsOpen} onClick={onGrants} />
      {closed
        ? <lab.Button size="sm" icon={IconPlayOutlineRegular} disabled={viewer} onClick={onReopen}>{t('reopen')}</lab.Button>
        : <lab.Button size="sm" icon={IconCloseOutlineRegular} disabled={viewer} onClick={onClose}>{t('endSession')}</lab.Button>}
    </header>
  )
}

/**
 * Render the Session chrome: header, checkpoints, and the allowance popover. All data and callbacks arrive as props.
 * @param props - the Session, related entities, state flags, copy, and the action callbacks.
 * @returns the panel for one of the Data, Empty, Loading, and Error states.
 */
export function SessionPanel(props: SessionPanelProps): ReactNode {
  const { session, checkpoints, allowances, people, now, loading, error, viewer = false, t, onRetry } = props
  const [grantsOpen, setGrantsOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useDismissOnOutsidePointer(root, grantsOpen, setGrantsOpen)
  if (loading === true) return <div className={css.panel}><Loading t={t} /></div>
  if (error === true) {
    return (
      <div className={css.panel}>
        <lab.ErrorState title={t('couldNotLoadTheSession')} desc={t('theSessionDataDidNot')}
          retryLabel={t('retry')} {...(onRetry === undefined ? {} : { onRetry })} />
      </div>
    )
  }
  if (session === undefined) {
    return (
      <div className={css.panel}>
        <lab.EmptyState icon={IconBranchOutlineRegular} title={t('noSession')}
          desc={t('pickASessionOrStart')} />
      </div>
    )
  }
  const nameOf = (id: string): string => people.find(person => person.id === id)?.name ?? id
  const agent = nameOf(session.agent)
  const mine = checkpoints.filter(checkpoint => checkpoint.session === session.id)
  const active = allowances.filter(allowance => allowance.agent === session.agent && allowance.status === 'active')
  return (
    <div className={css.panel} ref={root} data-status={session.status}>
      <Header session={session} agent={agent} viewer={viewer} allowances={active.length} t={t} grantsOpen={grantsOpen}
        onRename={props.onRename} onClose={props.onClose} onReopen={props.onReopen}
        onGrants={() => { setGrantsOpen(!grantsOpen) }} />
      {grantsOpen && (
        <GrantsPopover
          agentName={agent}
          allowances={active}
          now={now}
          viewer={viewer}
          t={t}
          permissionMode={props.permissionMode}
          onSelectMode={props.onSelectMode}
          agentPerms={props.agentPerms}
          plugins={props.plugins}
          onSetAccess={props.onSetAccess}
          onOpenAgentProfile={props.onOpenAgentProfile}
          onRevoke={props.onRevoke}
          onGrant={props.onGrant}
          onClose={() => { setGrantsOpen(false) }}
        />
      )}
      <CheckpointList checkpoints={mine} nameOf={nameOf} viewer={viewer} t={t}
        onCheckpoint={props.onCheckpoint} onRevert={props.onRevert} />
    </div>
  )
}
