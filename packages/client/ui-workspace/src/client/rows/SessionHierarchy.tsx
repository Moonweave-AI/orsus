/** Domain paths reuse ordinary Session rows, including selection, attention, and row actions. */
import { useEffect, useMemo, useState, useRef, type CSSProperties, type ReactNode } from 'react'
import { IconAgentPresetOutlineRegular, IconChevronRightOutlineRegular, IconDeliverDocRegular,
  IconFolderCloseRegular, IconWorkspaceTreeOutlineRegular, Tooltip } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { SessionHierarchyGroup, SessionHierarchyState } from '../session-hierarchy.ts'
import type { SessionNode } from '../tree.ts'
import type { WorkspaceBrowserProps } from '../contract/slots.ts'
import { SessionNodeItem } from './Rows.tsx'
import css from './SessionHierarchy.module.css'

interface Branch {
  readonly key: string
  readonly group: SessionHierarchyGroup
  readonly children: Map<string, Branch>
  readonly sessions: SessionNode[]
}

/**
 * Render contributed hierarchy paths with the sidebar's existing session actions.
 * @param props - authorized rows and paths, current selection, and ordinary row actions.
 * @returns a collapsible hierarchy without a separate scroll container.
 */
export function SessionHierarchy({ rows, hierarchy, currentId, revealSessionId, onSessionRevealed,
  open, requestSessionRename, renderSlot, t }: Pick<WorkspaceBrowserProps, 'open' | 'requestSessionRename' | 'renderSlot' | 't'> & {
    readonly rows: readonly SessionNode[]
    readonly hierarchy: SessionHierarchyState
    readonly currentId: SessionId | undefined
    readonly revealSessionId: SessionId | undefined
    readonly onSessionRevealed: (id: SessionId) => void
  }) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [expandedSessions, setExpandedSessions] = useState<ReadonlySet<string>>(new Set())
  const roots = useMemo(() => {
    const tree = new Map<string, Branch>()
    for (const row of rows) {
      let children = tree, branch: Branch | undefined
      const identities: string[] = []
      for (const group of hierarchy.paths.get(row.id) ?? []) {
        identities.push(group.id)
        const key = JSON.stringify(identities)
        branch = children.get(group.id)
        if (branch === undefined) {
          branch = { key, group, children: new Map(), sessions: [] }
          children.set(group.id, branch)
        }
        children = branch.children
      }
      branch?.sessions.push(row)
    }
    return tree
  }, [hierarchy.paths, rows])
  const lastReveal = useRef<string | null>(null)
  useEffect(() => {
    const target = revealSessionId ?? currentId
    if (target === undefined) return
    const ids: string[] = [], keys = new Set<string>()
    for (const group of hierarchy.paths.get(target) ?? []) { ids.push(group.id); keys.add(JSON.stringify(ids)) }
    const signature = JSON.stringify([target, [...keys]])
    if (lastReveal.current === signature) return
    lastReveal.current = signature
    setCollapsed(previous => new Set([...previous].filter(key => !keys.has(key))))
  }, [currentId, revealSessionId, hierarchy.paths])
  const now = Date.now()
  const renderBranch = (branch: Branch, depth: number): ReactNode => {
    const expanded = !collapsed.has(branch.key)
    const Icon = branch.group.kind === 'agent' ? IconAgentPresetOutlineRegular
      : branch.group.kind === 'page' ? IconDeliverDocRegular
        : branch.group.kind === 'directory' ? IconFolderCloseRegular : IconWorkspaceTreeOutlineRegular
    const showAll = expandedSessions.has(branch.key)
    const visible = showAll ? branch.sessions : branch.sessions.filter((row, index) => index < 5
      || row.id === currentId || row.id === revealSessionId || row.running || row.completed || row.pendingInteraction !== undefined)
    const hiddenCount = branch.sessions.length - visible.length
    const style = { '--dsh-workspace-indent': `${Math.min(depth, 6) * 10}px` } as CSSProperties
    return <div key={branch.key} role="group" aria-label={branch.group.label}>
      <Tooltip label={branch.group.label} side="right"><button type="button" className={css.group} style={style} aria-expanded={expanded}
        onClick={() => { setCollapsed((previous) => {
          const next = new Set(previous)
          if (next.has(branch.key)) next.delete(branch.key); else next.add(branch.key)
          return next
        }) }}>
        <IconChevronRightOutlineRegular size={13} className={expanded ? css.expanded : undefined} />
        {branch.group.avatar?.kind === 'image' ? <img className={css.avatar} src={branch.group.avatar.src} alt="" />
          : branch.group.avatar?.kind === 'emoji' ? <span className={css.avatar} aria-hidden="true">{branch.group.avatar.text}</span>
            : <Icon size={16} />}<span>{branch.group.label}</span>
      </button></Tooltip>
      {!expanded ? null : <>
        {[...branch.children.values()].map(child => renderBranch(child, depth + 1))}
        <div style={{ '--dsh-workspace-indent': `${Math.min(depth + 1, 6) * 10}px` } as CSSProperties}>
          {visible.map(node => <SessionNodeItem key={node.id} node={node} currentId={currentId} now={now}
            onOpen={open} onRenameRequest={requestSessionRename} renderSlot={renderSlot} t={t} showIdentity={branch.group.kind !== 'agent'}
            onReveal={node.id === revealSessionId ? () => { onSessionRevealed(node.id) } : undefined} />)}
          {!showAll && hiddenCount === 0 ? null : <button type="button" className={css.more} onClick={() => {
            setExpandedSessions((previous) => {
              const next = new Set(previous)
              if (next.has(branch.key)) next.delete(branch.key); else next.add(branch.key)
              return next
            })
          }}>{showAll ? t('sessions.collapse') : t('sessions.expand', { n: hiddenCount })}</button>}
        </div>
      </>}
    </div>
  }
  return <div data-row-key="session-hierarchy">{[...roots.values()].map(branch => renderBranch(branch, 0))}</div>
}
