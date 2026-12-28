/** Task detail peek: title, properties, description, sub-tasks, and relations, with the task actions menu. */

import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ShieldAlert } from 'lucide-react'
import { EntityRichText, SidePeekContext, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { StoreResult } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { ActorName } from './Activity.tsx'
import { dueTone, fieldSpec, prioLabel, statusLabel, useDueText, type FieldKind } from './cells.tsx'
import { LabelChip } from './ManageLabels.tsx'
import { LabelPicker } from './Labels.tsx'
import { PrioIcon, projectIcon, StatusIcon, Who } from './parts.tsx'
import { ChangeNotice, RelationsEditor, Subtasks, TaskAttachments, TaskComments, TaskRunCard } from './PeekParts.tsx'
import { isoOf, offsetOf } from './Dialogs.tsx'
import { useFmtDate, useName, usePersonOf, useT, useWork, type Task, personFace } from './model.tsx'
import { G } from './icons.tsx'
import css from './projects.module.css'

const { cx } = kit

/** Props of {@link Peek}. */
export interface PeekProps {
  task: Task
  all: readonly Task[]
  onPatch: (p: Partial<Task>) => Promise<StoreResult> | void
  onClose: () => void
  /** Moves to the next (1) or previous (-1) task of the list. */
  onNav?: ((dir: 1 | -1) => void) | undefined
  onOpen: (id: string) => void
  /** Entries of the more menu. */
  menu?: kit.MenuEntry[] | undefined
  onManageLabels?: (() => void) | undefined
  onMilestones?: (() => void) | undefined
  /** Opens a workspace document by id or title. */
  openDoc?: ((ref: string) => void) | undefined
  /** True when rendered inside the shell SidePeekHost, omitting the duplicate PeekFrame header bar. */
  embedded?: boolean | undefined
  /** Shown in place of the relations while `all` does not hold every task yet. */
  allPending?: ReactNode
}

/**
 * The peek panel content.
 * @param props - see {@link PeekProps}.
 * @returns the peek.
 */
export function Peek({
  task: x, all, onPatch, onClose, onNav, onOpen, menu, onManageLabels, onMilestones, openDoc, embedded = false,
  allPending,
}: PeekProps) {
  const t = useT(); const work = useWork(); const fmt = useFmtDate()
  const dueText = useDueText(); const name = useName(); const personOf = usePersonOf()
  const push = kit.useLabToast()
  const isSelf = useCallback((id: string | undefined): boolean => (
    id !== undefined && (id === work.actor || work.selfActors?.has(id) === true)
  ), [work.actor, work.selfActors])
  const peekEnv = useContext(SidePeekContext)
  const [headerHost, setHeaderHost] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!embedded || peekEnv === undefined) { setHeaderHost(null); return }
    const explicit = 'headerActions' in peekEnv
      ? (peekEnv as { readonly headerActions?: HTMLElement | null }).headerActions ?? null
      : null
    if (explicit !== null) { setHeaderHost(explicit); return }
    const header = peekEnv.body?.parentElement?.previousElementSibling
    if (!(header instanceof HTMLElement)) { setHeaderHost(null); return }
    const closeBtn = header.querySelector('button:last-of-type')
    const slot = document.createElement('div')
    slot.setAttribute('data-peek-header-actions', 'true')
    slot.style.display = 'inline-flex'
    slot.style.alignItems = 'center'
    slot.style.gap = '4px'
    slot.style.flexShrink = '0'
    if (closeBtn !== null && closeBtn.parentElement === header) {
      header.insertBefore(slot, closeBtn)
    } else {
      header.appendChild(slot)
    }
    setHeaderHost(slot)
    return () => {
      slot.remove()
      setHeaderHost(null)
    }
  }, [embedded, peekEnv])
  const rev = x.rev ?? 0
  const [seen, setSeen] = useState(rev)
  const [editingDesc, setEditingDesc] = useState(false)
  const ownPendingRef = useRef(0)
  useEffect(() => {
    ownPendingRef.current = 0
    setSeen(x.rev ?? 0)
    setEditingDesc(false)
  }, [x.id])
  useEffect(() => {
    if (rev > seen && ((isSelf(x.lastBy) && x.lastByAgent !== true) || ownPendingRef.current > 0)) {
      setSeen(rev)
    }
  }, [rev, seen, x.lastBy, x.lastByAgent, isSelf])
  const handlePatchAsync = useCallback((patch: Partial<Task>) => {
    const result = onPatch(patch)
    if (result !== undefined && typeof result.then === 'function') {
      ownPendingRef.current += 1
      return result.then((res) => {
        ownPendingRef.current = Math.max(0, ownPendingRef.current - 1)
        if (res.ok) {
          const patchedRev = res.patches
            .filter(item => item.kind === 'task' && item.id === x.id)
            .reduce((max, item) => Math.max(max, item.rev), 0)
          const floor = patchedRev > 0 ? patchedRev : rev + 1
          setSeen(prev => Math.max(prev, floor))
        }
        return res
      })
    }
    return undefined
  }, [onPatch, rev, x.id])
  const handlePatch = useCallback((patch: Partial<Task>): void => {
    void handlePatchAsync(patch)
  }, [handlePatchAsync])
  const projects = work.projects.filter(p => p.status === 'active')
  const p = personOf(x.assignee)
  const project = work.projects.find(q => q.id === x.project)
  const milestones = work.milestones.filter(m => m.project === x.project).sort((a, b) => a.at - b.at)
  const ms = milestones.find(m => m.id === x.milestone)
  const spec = (k: FieldKind) => fieldSpec(k, x, handlePatch, { t, fmt, people: work.people, projects, name })
  const sel = (k: 'status' | 'prio' | 'project', label: string, display: ReactNode) => {
    const f = spec(k)
    return <kit.InlineProperty kind="select" label={label} value={f.value[0] as string} options={f.options} onChange={f.set} display={display} />
  }
  const copyLink = (): void => {
    void navigator.clipboard.writeText(`#/projects/${x.id}`)
    push({ v: 'success', title: t('linkCopied') })
  }
  const menuNode = menu === undefined
    ? undefined
    : <kit.Menu align="end" label={t('moreMenu')} trigger={({ ref, onClick }) => <kit.IconButton ref={ref} icon={G.more} label={t('moreMenu')} onClick={onClick} />} items={menu} />
  const embeddedActions = embedded ? (
    <span className={cx(css['row'], css['gap1'])}>
      {onNav !== undefined && <kit.IconButton icon={G.up} label={t('previousItem')} onClick={() => { onNav(-1) }} />}
      {onNav !== undefined && <kit.IconButton icon={G.down} label={t('nextItem')} onClick={() => { onNav(1) }} />}
      <kit.IconButton icon={G.copy} label={t('copyLink')} onClick={copyLink} />
      {menuNode}
    </span>
  ) : null
  const isBlockedVisible = x.blocked === true && x.status !== 'done' && x.status !== 'canceled'
  const body = (
    <div className={css['pj-peekbody']}>
      {embedded && headerHost !== null && createPortal(embeddedActions, headerHost)}
      <ChangeNotice task={x} seen={seen} onSeen={() => { setSeen(x.rev ?? 0) }} />
      <div className={cx(css['col'])} style={{ gap: 0 }}>
        <div className={cx(css['row'], css['gap2'])}>
          {embedded && <span className={cx(css['mono'], css['c3'], css['tnum'])}>{x.id}</span>}
          {isBlockedVisible && <kit.Badge v="danger"><ShieldAlert size={12} />{t('blocked')}</kit.Badge>}
          {x.status === 'canceled' && <kit.Badge>{t('canceled')}</kit.Badge>}
          {embedded && <span className={css['grow']} />}
          {(x.by !== undefined || x.byAgent === true) && (
            <span className={cx(css['t-caption'], css['c3'], css['row'], css['gap1'])}>
              {t('createdBy2')} <ActorName id={x.by} agentAuthored={x.byAgent} forMember={x.forMember} />
            </span>
          )}
          {embedded && headerHost === null && embeddedActions}
        </div>
        {x.canceledReason !== undefined && x.canceledReason !== '' && <p className={cx(css['t-caption'], css['c3'])} style={{ margin: 0 }}>{t('canceledBecause')}<EntityRichText text={x.canceledReason} /></p>}
        <kit.InlineText as="h2" className={cx(css['t-title'], css['pj-ptitle'])} value={x.title[0]} placeholder={t('taskTitle')} ariaLabel={t('taskTitle')}
          onCommit={(v) => { const n = v.trim().slice(0, 200); if (n !== '' && n !== x.title[0]) handlePatch({ title: [n, n] }) }} />
        <div className={css['pj-propgrid']}>
          <kit.PropertyGrid>
            {sel(
              'status',
              t('status'),
              <span className={cx(css['row'], css['gap2'])}>
                <StatusIcon status={x.status} />
                <span>{statusLabel(t, x.status)}</span>
              </span>,
            )}
            {sel(
              'prio',
              t('priority'),
              <span className={cx(css['row'], css['gap2'])}>
                <PrioIcon prio={x.prio} />
                <span>{prioLabel(t, x.prio)}</span>
              </span>,
            )}
            <kit.PropertyRow label={t('assignee')}>
              <kit.PersonPicker
                presence
                people={work.people.map(person => personFace(person.id, person, name, work.locale))}
                value={x.assignee}
                onChange={(nextId) => { handlePatch({ assignee: nextId }) }}
                allowUnassigned
                unassignedLabel={t('unassigned')}
                ariaLabel={t('assignee')}
                trigger={({ ref, onClick, open }) => (
                  <button ref={ref} type="button" className={css['pj-ipval']} aria-haspopup="listbox" aria-expanded={open} onClick={onClick}>
                    <span className={cx(css['row'], css['gap2'])}>
                      <Who id={x.assignee} size={18} live />
                      <span>{p === undefined ? t('unassigned') : name(p)}</span>
                      {p?.kind === 'agent' && <kit.Badge>{t('agent2')}</kit.Badge>}
                    </span>
                  </button>
                )}
              />
            </kit.PropertyRow>
            <kit.InlineProperty
              kind="date"
              label={t('dueDate')}
              value={x.due === null ? null : isoOf(work.today, x.due)}
              locale={work.locale}
              onChange={(v) => { handlePatch({ due: v === null ? null : offsetOf(work.today, v) }) }}
              display={x.due === null
                ? <span className={css['c3']}>{t('setDate')}</span>
                : <span className={css['pj-due']} data-tone={dueTone(x.due, x.status)} style={{ padding: 0 }}>{dueText(x.due)}</span>}
            />
            {sel(
              'project',
              t('project'),
              <span className={cx(css['row'], css['gap2'])}>
                <kit.I icon={projectIcon(x.project)} size={16} />
                <span>{project === undefined ? x.project : project.name[0]}</span>
              </span>,
            )}
            <kit.PropertyRow label={t('labels')}>
              <LabelPicker
                value={x.labels}
                onChange={(v) => { handlePatch({ labels: v }) }}
                onManage={onManageLabels}
                trigger={({ ref, onClick, open }) => (
                  <button
                    ref={ref}
                    type="button"
                    className={css['pj-ipval']}
                    aria-haspopup="listbox"
                    aria-expanded={open}
                    aria-label={t('editLabels')}
                    onClick={onClick}
                  >
                    {x.labels.length === 0
                      ? <span className={css['c3']}>{t('addLabels')}</span>
                      : <span className={css['pj-ipchips']}>{x.labels.map(k => <LabelChip key={k} id={k} />)}</span>}
                  </button>
                )}
              />
            </kit.PropertyRow>
            <kit.InlineProperty
              kind="select"
              label={t('milestone')}
              value={x.milestone ?? 'none'}
              placeholder={t('none')}
              options={[
                { id: 'none', label: t('noMilestone') },
                ...milestones.map(m => ({ id: m.id, label: m.title[0], sub: fmt(m.at) })),
                { id: '__new', label: t('newMilestone'), icon: G.plus },
              ]}
              onChange={(v) => { if (v === '__new') onMilestones?.(); else handlePatch({ milestone: v === 'none' ? null : v }) }}
              display={ms === undefined
                ? <span className={css['c3']}>{t('none')}</span>
                : <span className={cx(css['row'], css['gap2'])}><span className={css['pj-diamond']} />{ms.title[0]}</span>}
            />
            <kit.InlineProperty
              kind="number"
              label={t('estimate')}
              value={x.est ?? null}
              unit={t('pts')}
              onChange={(v) => { handlePatch({ est: v }) }}
              placeholder={t('setEstimate')}
            />
          </kit.PropertyGrid>
        </div>
        <TaskRunCard task={x} onPatch={handlePatchAsync} openDoc={openDoc} />
        <h3 className={cx(css['pj-sh'], css['t-ui'], css['c1'])}>{t('description')}</h3>
        {!editingDesc && x.desc !== undefined && /(?:orsus|cantilune|dsh):\/\/|\[\[/u.test(x.desc[0]) ? (
          <div
            className={cx(css['t-body'], css['c2'], css['pj-desc'])}
            role={work.readOnly ? undefined : 'textbox'}
            tabIndex={work.readOnly ? undefined : 0}
            aria-label={t('description')}
            onClick={(event) => {
              if (work.readOnly) return
              const target = event.target instanceof Element ? event.target : null
              if (target?.closest('a,button,[role="button"],[data-entity-chip]') !== null) return
              setEditingDesc(true)
            }}
            onKeyDown={(event) => {
              if (!work.readOnly && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault()
                setEditingDesc(true)
              }
            }}
          >
            <EntityRichText text={x.desc[0]} />
          </div>
        ) : (
          <kit.InlineText
            multiline
            autoFocus={editingDesc}
            className={cx(css['t-body'], css['c2'], css['pj-desc'])}
            value={x.desc === undefined ? '' : x.desc[0]}
            placeholder={t('addADescription')}
            ariaLabel={t('description')}
            onCancel={() => { setEditingDesc(false) }}
            onCommit={(v) => {
              setEditingDesc(false)
              if (v !== (x.desc?.[0] ?? '')) handlePatch({ desc: [v, v] })
            }}
          />
        )}
        <Subtasks task={x} onPatch={handlePatch} />
        {allPending ?? <RelationsEditor task={x} all={all} onPatch={handlePatch} onOpen={onOpen} />}
        <TaskAttachments task={x} />
        <TaskComments task={x} />
      </div>
    </div>
  )
  const content = work.readOnly ? <fieldset disabled className={css['pj-ro']}>{body}</fieldset> : body
  if (embedded) return content
  return (
    <kit.PeekFrame variant="panel" title={`${t('task')} · ${x.id}`} onClose={onClose}
      {...(onNav === undefined ? {} : { actions: <>
        <kit.IconButton icon={G.up} label={t('previousItem')} kbd="K" onClick={() => { onNav(-1) }} />
        <kit.IconButton icon={G.down} label={t('nextItem')} kbd="J" onClick={() => { onNav(1) }} />
      </> })}
      items={menu}
      onCopy={menu === undefined ? copyLink : undefined}>
      {content}
    </kit.PeekFrame>
  )
}
