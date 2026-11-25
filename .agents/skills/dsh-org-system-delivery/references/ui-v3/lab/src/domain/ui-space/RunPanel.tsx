/**
 * Plan, run and review for one task (C5, C6). Plan items are accepted or dropped; the run shows the live strip (P31)
 * and outputs; the review shows evidence, a diff and accept / request changes / reopen. Lands in `SpaceTaskExecution.tsx`.
 */
import { useEffect, useState } from 'react'
import { Avatar, Button, EmptyState, Field, IconCheck, IconClose, IconPlay, IconPause, IconSparkle, IconChevronDown, MemberPicker, Notice, ProgressBar, StatusChip, TextArea, TextInput, confirm, toast, cx, type MemberOption } from '../../ds/index.ts'
import { actions, usePeople, type Task } from '../../store/index.ts'
import { formatCurrency, loc, relativeTime, useLang, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { reportError, usePersonName } from '../../screens/work/model.ts'
import css from './RunPanel.module.css'

const useNow = (active: boolean): number => {
  const [n, setN] = useState(Date.now())
  useEffect(() => { if (!active) return; const id = setInterval(() => { setN(Date.now()) }, 1000); return () => { clearInterval(id) } }, [active])
  return n
}
const mmss = (ms: number): string => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
const stepSeconds = (runId: string, i: number): number => 4 + ((runId.charCodeAt(runId.length - 1) + i * 7) % 19)

const DIFFS: { file: string; add: number; del: number; lines: string[] }[] = [
  { file: 'docs/release-notes.md', add: 24, del: 3, lines: ['@@ -12,5 +12,9 @@', ' ## Highlights', '-Faster exports.', '+Exports now stream in chunks, cutting wait time by 40%.', '+Upgrades from 1.x keep your saved views.', ' ## Fixes'] },
  { file: 'CHANGELOG.md', add: 11, del: 0, lines: ['@@ -1,3 +1,8 @@', '+## 2.0.0', '+- Usage-based billing preview', '+- New onboarding checklist'] },
  { file: 'scripts/build-release.ts', add: 19, del: 5, lines: ['@@ -40,6 +40,10 @@', ' const tag = nextTag()', '-await run("build")', '+await run("build", { cache: true })', '+await run("smoke")'] },
]

function Diff({ task }: { task: Task }) {
  const t = useT()
  const [open, setOpen] = useState<string | null>(null)
  const n = Math.max(1, Math.min(DIFFS.length, task.review?.files ?? 1))
  return (
    <ul className={css.diff}>
      {DIFFS.slice(0, n).map((d) => (
        <li key={d.file}>
          <button type="button" className={css.diffHead} aria-expanded={open === d.file} onClick={() => { setOpen(open === d.file ? null : d.file) }}>
            <IconChevronDown size={14} className={cx(css.chev, open === d.file && css.chevOpen)} /><code>{d.file}</code>
            <span className={css.diffStat}><b data-k="add">+{d.add}</b><b data-k="del">−{d.del}</b></span>
          </button>
          {open === d.file && <pre className={css.hunk} aria-label={t('work.diff.of', { f: d.file })}>{d.lines.map((l, i) => <span key={i} data-k={l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : l[0] === '@' ? 'at' : undefined}>{l}{'\n'}</span>)}</pre>}
        </li>
      ))}
    </ul>
  )
}

export function RunPanel({ task }: { task: Task }) {
  const t = useT()
  const lang = useLang()
  const name = usePersonName()
  const people = usePeople()
  const agent = people.find((p) => p.id === task.assigneeId && p.kind === 'agent')
  const [busy, setBusy] = useState<string | null>(null)
  const [changing, setChanging] = useState(false)
  const [note, setNote] = useState('')
  const [step, setStep] = useState('')
  const [preview, setPreview] = useState<string | null>(null)
  const run = task.run
  const review = task.review
  const now = useNow(run?.status === 'running')
  const act = async (key: string, fn: () => Promise<unknown>): Promise<void> => { setBusy(key); try { await fn() } catch (e) { reportError(e, () => { void act(key, fn) }) } finally { setBusy(null) } }
  const proposed = task.plan.filter((p) => p.status === 'proposed')
  const accepted = task.plan.filter((p) => p.status === 'accepted' || p.status === 'done').length
  const live = task.plan.filter((p) => p.status !== 'dropped').length
  const stepNow = run ? Math.min(run.step, run.steps.length) : 0
  return (
    <div className={css.root}>
      <section aria-labelledby="pl-h">
        <div className={css.head}><h3 id="pl-h" className={css.h3}>{t('work.plan')}</h3>{live > 0 && <span className={css.count}>{accepted}/{live}</span>}
          {proposed.length > 1 && <Button size="sm" variant="ghost" onClick={() => { void act('all', async () => { for (const p of proposed) await actions.space.acceptPlanItem(task.id, p.id) }) }}>{t('work.acceptAll')}</Button>}</div>
        {task.plan.length === 0 ? (
          <EmptyState compact icon={<IconSparkle size={20} />} title={t('work.planEmpty')} body={agent ? t('work.planEmptyBody') : t('work.planManual')} primary={agent ? <Button size="sm" variant="accent" loading={busy === 'plan'} onClick={() => { void act('plan', () => actions.space.draftPlan(task.id)) }}>{busy === 'plan' ? t('work.drafting', { name: loc(agent.name, lang) }) : t('work.draftPlan')}</Button> : undefined} />
        ) : (
          <ul className={css.plan}>
            {task.plan.map((p) => (
              <li key={p.id} data-status={p.status}>
                <span className={css.glyph} aria-hidden="true">{p.status === 'done' || p.status === 'accepted' ? <IconCheck size={12} /> : p.status === 'dropped' ? <IconClose size={12} /> : null}</span>
                <span className={css.planTitle}>{loc(p.title, lang)}</span>
                {p.status === 'proposed' ? <span className={css.acts}><Button size="sm" variant="ghost" onClick={() => { void act('p' + p.id, () => actions.space.dropPlanItem(task.id, p.id)) }}>{t('work.drop')}</Button><Button size="sm" variant="ghost" onClick={() => { void act('p' + p.id, () => actions.space.acceptPlanItem(task.id, p.id)) }}>{t('work.accept')}</Button></span> : <span className={css.muted}>{t(`work.plan.${p.status}`)}</span>}
              </li>
            ))}
          </ul>
        )}
        <form className={css.addStep} onSubmit={(e) => { e.preventDefault(); const v = step.trim(); if (v) void act('add', async () => { await actions.taskExt.addPlanItem(task.id, v); setStep('') }) }}>
          <TextInput value={step} placeholder={t('work.addStep')} aria-label={t('work.addStep')} onChange={(e) => { setStep(e.target.value) }} />
          <Button size="sm" type="submit" disabled={!step.trim()}>{t('common.add')}</Button>
        </form>
      </section>

      <section aria-labelledby="run-h">
        <div className={css.head}><h3 id="run-h" className={css.h3}>{t('work.run')}</h3></div>
        {!agent && !run && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 280 }}>
            <p className={css.muted} style={{ margin: 0 }}>{t('work.runNeedsAgent')}</p>
            <MemberPicker
              people={people.filter((p) => p.kind === 'agent').map((p): MemberOption => ({ id: p.id, kind: 'agent', name: loc(p.name, lang), role: t('common.agent') }))}
              value=""
              aria-label={t('work.peek.assignee')}
              placeholder={t('work.peek.assignee')}
              onChange={(v) => { if (v) void act('assign', () => actions.space.saveTask({ id: task.id, patch: { assigneeId: v } })) }}
            />
          </div>
        )}
        {run && (
          <div className={css.strip} data-status={run.status}>
            <div className={css.stripHead}>
              {agent && <Avatar kind="agent" name={loc(agent.name, lang)} size={24} />}
              <div className={css.stripTitle}><strong>{loc(task.title, lang)}</strong><span className={css.muted}>{run.status === 'running' ? t('work.strip.step', { n: Math.min(stepNow + 1, run.steps.length), total: run.steps.length }) : t(`work.run.${run.status}`)}</span></div>
              <StatusChip status={run.status === 'running' ? 'running' : run.status === 'done' ? 'done' : run.status === 'failed' ? 'failed' : 'queued'} label={run.status === 'running' ? t('work.strip.running', { time: mmss(now - run.startedAt) }) : run.finishedAt ? t('work.strip.took', { time: mmss(run.finishedAt - run.startedAt) }) : t(`work.run.${run.status}`)} />
              {agent && <Button size="sm" variant="ghost" onClick={() => { navigate(`/session/new?creator=agent&resident=${agent.id}&task=${task.id}`) }}>{t('work.openRun')}</Button>}
              {run.status === 'running' && <Button size="sm" variant="ghost" icon={<IconPause size={14} />} loading={busy === 'stop'} onClick={() => { void act('stop', () => actions.taskExt.stopRun(task.id)) }}>{t('work.stopRun')}</Button>}
            </div>
            <ProgressBar value={Math.round((stepNow / run.steps.length) * 100)} tone={run.status === 'failed' ? 'danger' : run.status === 'done' ? 'success' : 'agent'} label={t('work.run')} />
            <ol className={css.steps}>{run.steps.map((s, i) => { const st = i < stepNow ? 'done' : i === stepNow && run.status === 'running' ? 'current' : 'pending'; return <li key={i} data-state={st}><span aria-hidden="true" />{loc(s, lang)}<em>{st === 'done' ? `${stepSeconds(run.id, i)}s` : ''}</em></li> })}</ol>
            <p className={css.muted}>{t('work.runCost', { v: formatCurrency(run.cost) })}</p>
          </div>
        )}
        {agent && run?.status !== 'running' && (
          <div className={css.runBtns}>
            <Button size="sm" variant={run ? 'ghost' : accepted === 0 ? 'secondary' : 'accent'} icon={<IconPlay size={14} />} loading={busy === 'run'} onClick={() => { void act('run', async () => { await actions.space.startRun(task.id); navigate(`/session/new?creator=agent&resident=${agent.id}&task=${task.id}`) }) }}>{run ? t('work.rerun') : t('work.startRun')}</Button>
            {!run && task.plan.length > 0 && accepted === 0 && <span className={css.muted}>{t('work.runNoAccepted')}</span>}
          </div>
        )}
        {run && run.outputs.length > 0 && (
          <>
            <h4 className={css.h4}>{t('work.outputs')}</h4>
            <ul className={css.outputs}>{run.outputs.map((o) => (
              <li key={o.name}><button type="button" onClick={() => { setPreview(preview === o.name ? null : o.name) }} aria-expanded={preview === o.name}><code>{o.name}</code><span className={css.kind}>{t(`work.out.${o.kind}`)}</span><span className={css.muted}>{o.size}</span></button>
                {preview === o.name && <p className={css.previewBox}>{t('work.out.preview')}</p>}</li>
            ))}</ul>
          </>
        )}
      </section>

      {review && (
        <section className={css.review} data-state={review.state} aria-labelledby="rv-h">
          <div className={css.head}><h3 id="rv-h" className={css.h3}>{t('work.review')}</h3>
            <StatusChip status={review.state === 'accepted' ? 'done' : review.state === 'changes' ? 'paused' : 'needs-you'} label={t(`work.review.${review.state}`)} /></div>
          {review.state === 'pending' && <p className={css.lead}>{t('work.reviewBody', { who: name(task.assigneeId) })}</p>}
          {review.state === 'accepted' && <p className={css.lead}>{t('work.reviewAccepted')}</p>}
          {review.note && review.state !== 'accepted' && <Notice tone="warn" title={t('work.review.changes')}>{loc(review.note, lang)}</Notice>}
          <h4 className={css.h4}>{t('work.evidence')}</h4>
          <ul className={css.evidence}>{review.evidence.map((e, i) => <li key={i}><IconCheck size={12} />{loc(e, lang)}</li>)}</ul>
          <h4 className={css.h4}>{t('work.changes', { files: review.files, add: review.additions, del: review.deletions })}</h4>
          {review.files > 0 && <Diff task={task} />}
          {review.state === 'pending' && !changing && (
            <div className={css.btns}>
              <Button variant="secondary" onClick={() => { setChanging(true) }}>{t('work.requestChanges')}</Button>
              <Button variant="primary" icon={<IconCheck size={14} />} loading={busy === 'accept'} onClick={() => { void act('accept', async () => { await actions.space.acceptRun(task.id); toast({ title: t('work.review.accepted'), tone: 'success' }) }) }}>{t('work.acceptRun')}</Button>
            </div>
          )}
          {changing && (
            <div className={css.changeBox}>
              <Field label={t('work.changeNote')}><TextArea rows={3} autoFocus value={note} placeholder={t('work.changeNotePlaceholder')} onChange={(e) => { setNote(e.target.value) }} /></Field>
              <div className={css.btns}><Button variant="ghost" onClick={() => { setChanging(false) }}>{t('common.cancel')}</Button><Button variant="primary" disabled={!note.trim()} loading={busy === 'reject'} onClick={() => { void act('reject', async () => { await actions.space.rejectPreview(task.id, note.trim()); setChanging(false); setNote('') }) }}>{t('work.sendChanges')}</Button></div>
            </div>
          )}
          {review.state === 'accepted' && <p className={css.muted}>{relativeTime(task.updatedAt)}</p>}
        </section>
      )}
    </div>
  )
}
