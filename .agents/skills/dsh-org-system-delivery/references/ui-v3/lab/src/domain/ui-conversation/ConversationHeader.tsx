/**
 * ConversationHeader: inline-renamable title, status, subagent lineage (`ui-subagent`), jobs indicator (`ui-jobs`),
 * Chat / Trajectory view switch, session actions menu and the right-sidebar toggle. Lands in `ui-conversation`.
 */
import { useState } from 'react'
import { Button, IconBot, IconChevronLeft, IconMore, Menu, Segmented, StatusChip, Tooltip } from '../../ds/index.ts'
import { IconPanelRight, IconTerminal } from './icons.tsx'
import { loc, useLang, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { actions, useStore, type Session } from '../../store/index.ts'
import type { Extra } from '../../store/domains/conversation.ts'
import { convActions } from '../../store/domains/conversation.ts'
import { reportError } from '../../screens/conversation/model.ts'
import { useSessionActions } from '../ui-workspace/SessionActions.tsx'
import css from './conversation.module.css'

export type ConvView = 'chat' | 'trajectory'

export function ConversationHeader({ session, extra, live, needsYou, view, onView, sideOpen, onSide }: { session: Session; extra: Extra; live: boolean; needsYou: boolean; view: ConvView; onView: (v: ConvView) => void; sideOpen: boolean; onSide: () => void }) {
  const t = useT(); const lang = useLang()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [menu, setMenu] = useState(false)
  const [jobsOpen, setJobsOpen] = useState(false)
  const [subOpen, setSubOpen] = useState(false)
  const { items, dialog } = useSessionActions(session)
  const title = loc(session.title, lang)
  const commit = async (): Promise<void> => {
    const v = draft.trim(); setEditing(false)
    if (!v || v === title) return
    try { await actions.session.rename(session.id, v) } catch (e) { reportError(e) }
  }
  const running = extra.jobs.filter((j) => j.status === 'running').length
  const status = needsYou ? 'needs-you' : live ? 'running' : 'done'
  const kids = extra.lineage.children
  const linkedTaskId = extra.flow?.params['task']
  const linkedTask = useStore((s) => (linkedTaskId ? s.c.tasks.find((x) => x.id === linkedTaskId) : undefined))
  const backRoute = extra.lineage.parent
    ? ROUTES.session((extra.lineage.parent as { id: string }).id)
    : linkedTaskId
      ? `/work/task/${linkedTaskId}`
      : extra.flow?.kind === 'hire' || extra.flow?.kind === 'offboard'
        ? ROUTES.workforce
        : extra.flow?.kind === 'automation'
          ? ROUTES.automations
          : extra.flow?.kind === 'charter'
            ? ROUTES.members
            : undefined
  const backLabel = extra.lineage.parent
    ? t('conv.lineage.parent')
    : linkedTask
      ? `${linkedTask.key}`
      : t('common.back')
  return (
    <header className={css.header}>
      {backRoute && (linkedTask ? (
        <Button size="sm" variant="ghost" icon={<IconChevronLeft size={14} />} onClick={() => { navigate(backRoute) }}>{backLabel}</Button>
      ) : (
        <Tooltip label={backLabel}><Button iconOnly variant="ghost" aria-label={backLabel} icon={<IconChevronLeft size={16} />} onClick={() => { navigate(backRoute) }} /></Tooltip>
      ))}
      <div className={css.titleWrap}>
        {editing
          ? <input className={css.titleInput} autoFocus aria-label={t('conv.sess.rename.label')} value={draft} onChange={(e) => { setDraft(e.target.value) }} onBlur={() => { void commit() }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void commit(); if (e.key === 'Escape') setEditing(false) }} />
          : <button type="button" className={css.title} title={t('conv.sess.rename')} onClick={() => { setDraft(title); setEditing(true) }}>{title}</button>}
        <span className={css.meta}><StatusChip status={status} label={t('conv.status.' + status)} />{session.pinned && <span className={css.hideNarrow}>{t('conv.sess.pinned')}</span>}</span>
      </div>
      <div className={css.hdrRight}>
        {kids.length > 0 && (
          <Menu open={subOpen} onClose={() => { setSubOpen(false) }} align="end"
            anchor={<Button variant="ghost" size="sm" icon={<IconBot size={14} />} aria-haspopup="dialog" aria-label={t('conv.lineage.children', { n: kids.length })} onClick={() => { setSubOpen((o) => !o) }}><span className={css.badge}>{kids.length}</span><span className={css.hideNarrow}>{t('conv.lineage.children', { n: kids.length })}</span></Button>}>
            <div className={css.popRows}>{kids.map((k) => <div key={k.id} className={css.popRow}><IconBot size={14} /><span>{loc(k.name, lang)}<br /><small>{loc(k.task, lang)}</small></span><StatusChip status={k.status === 'running' ? 'running' : 'done'} label={t('conv.status.' + (k.status === 'running' ? 'running' : 'done'))} /></div>)}</div>
          </Menu>
        )}
        {extra.jobs.length > 0 && (
          <Menu open={jobsOpen} onClose={() => { setJobsOpen(false) }} align="end"
            anchor={<Button variant="ghost" size="sm" icon={<IconTerminal size={14} />} aria-haspopup="dialog" aria-label={t('conv.jobs.title')} onClick={() => { setJobsOpen((o) => !o) }}>{running > 0 && <span className={css.badge}>{running}</span>}<span className={css.hideNarrow}>{t('conv.jobs.title')}</span></Button>}>
            <div className={css.popRows}>{extra.jobs.map((j) => (
              <div key={j.id}><div className={css.popRow}><code>{j.command}</code><StatusChip status={j.status === 'running' ? 'running' : j.status === 'done' ? 'done' : 'failed'} label={t('conv.jobs.' + j.status)} />
                {j.status === 'running' && <Button size="sm" variant="ghost" onClick={() => { convActions.killJob(session.id, j.id) }}>{t('conv.jobs.kill')}</Button>}</div><pre className={css.jobOut}>{j.output}</pre></div>))}</div>
          </Menu>
        )}
        <Segmented<ConvView> label={t('conv.view')} value={view} onChange={onView} options={[{ value: 'chat', label: t('conv.view.chat') }, { value: 'trajectory', label: t('conv.view.trajectory') }]} />
        <Menu open={menu} onClose={() => { setMenu(false) }} align="end"
          anchor={<Button iconOnly variant="ghost" aria-label={t('conv.sess.menu')} aria-haspopup="menu" icon={<IconMore size={16} />} onClick={() => { setMenu((o) => !o) }} />}
          items={items.flatMap((i) => [...(i.separatorBefore ? [{ type: 'separator' as const, id: 's' + i.id }] : []), { id: i.id, label: i.label, icon: i.icon, ...(i.danger ? { danger: true } : {}), ...(i.disabled ? { disabled: true } : {}) }])}
          onSelect={(id) => { setMenu(false); items.find((x) => x.id === id)?.onSelect() }} />
        <Tooltip label={t('conv.side.toggle')}><Button iconOnly variant="ghost" aria-pressed={sideOpen} aria-label={t('conv.side.toggle')} icon={<IconPanelRight size={16} />} onClick={onSide} /></Tooltip>
      </div>
      {dialog}
    </header>
  )
}
