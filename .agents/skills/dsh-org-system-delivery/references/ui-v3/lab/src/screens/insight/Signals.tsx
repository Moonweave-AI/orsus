/**
 * Signals (G1): radar plus story feed, source and relevance filters, story sheet (save, make task), and source
 * configuration (be-gap, local). Routes: /signals, /signals/story/:id, /signals/sources.
 */
import { LayoutSkeleton } from '../../domain/client-ui-goals-dashboards/LayoutSkeleton.tsx'
import kpiBand from '../../domain/client-ui-goals-dashboards/KpiBand.module.css'
import { useMemo, useState } from 'react'
import { BentoCell, BentoGrid, Button, Dialog, EmptyState, Field, IconAlertCircle, IconStar, IconPlus, IconSettings, IconSparkle, IconTrash, KpiCard, Notice, Select, Sheet, Switch, TextInput, Card, CardBody, CardHeader, toast } from '../../ds/index.ts'
import { BarList, RadialProgress, Sparkline } from '../../ds/charts/index.ts'
import { actions, useStore, type Story } from '../../store/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate } from '../../app/router.ts'
import { clearForcedState } from '../../app/screenState.tsx'
import { toastUndo } from '../../app/undo.ts'
import { ROUTES } from '../../app/routes.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { reportError, SheetStates } from '../automation/parts.tsx'
import { sourcesStore, useSources } from './sources.ts'
import './i18n.ts'
import './i18n2.ts'
import css from './signals.module.css'

const SEV_COLOR = { urgent: 'var(--dsx-danger)', watch: 'var(--dsx-warn)', info: 'var(--dsx-info)' } as const

const CATS = ['indigo', 'violet', 'sky', 'teal', 'emerald', 'amber', 'orange', 'rose', 'fuchsia', 'slate'] as const
const catOfSource = (src: string): (typeof CATS)[number] => { let h = 7; for (const ch of src) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return CATS[h % CATS.length] as (typeof CATS)[number] }
const catStyle = (c: (typeof CATS)[number]): React.CSSProperties => ({ '--cat': `var(--dsx-cat-${c})`, '--cat-tint': `var(--dsx-cat-${c}-tint)`, '--cat-text': `var(--dsx-cat-${c}-text)`, '--cat-ring': `var(--dsx-cat-${c}-ring)` }) as React.CSSProperties
const shortSource = (s: string): string => (s.length > 14 ? s.slice(0, 13) + '…' : s)

/** Signal radar: concentric relevance rings, one spoke per source, dots sized by severity, hover card and keyboard-focusable dots. */
function Radar({ stories, sources, onOpen }: { stories: Story[]; sources: string[]; onOpen: (id: string) => void }) {
  const t = useT()
  const lang = useLang()
  const [hover, setHover] = useState<string | null>(null)
  const R = 130
  const C = 170
  const n = Math.max(1, sources.length)
  const angleOf = (i: number): number => (i / n) * Math.PI * 2 - Math.PI / 2
  const pts = stories.map((s) => {
    const si = Math.max(0, sources.indexOf(s.source))
    const jitter = (s.id.charCodeAt(s.id.length - 1) % 7) / 7 - 0.5
    const a = ((si + 0.5 + jitter * 0.6) / n) * Math.PI * 2 - Math.PI / 2
    const r = R * (1 - s.relevance / 100) * 0.9 + 16
    return { s, x: C + Math.cos(a) * r, y: C + Math.sin(a) * r }
  })
  const tip = hover ? pts.find((p) => p.s.id === hover) : undefined
  return (
    <div className={css.radarBox}>
      <svg className={css.radar} viewBox={`-60 0 ${C * 2 + 120} ${C * 2}`} role="group" aria-label={t('sig.radar')}>
        <defs>
          <radialGradient id="sigFill" cx="50%" cy="50%" r="50%"><stop offset="0" stopColor="var(--dsx-accent-fill)" stopOpacity="0.14" /><stop offset="1" stopColor="var(--dsx-accent-fill)" stopOpacity="0" /></radialGradient>
          <linearGradient id="sigSweep" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="var(--dsx-accent-fill)" stopOpacity="0" /><stop offset="1" stopColor="var(--dsx-accent-fill)" stopOpacity="0.28" /></linearGradient>
        </defs>
        <circle cx={C} cy={C} r={R + 12} fill="url(#sigFill)" />
        {[1, 0.7, 0.4].map((k) => <circle key={k} cx={C} cy={C} r={R * k} className={css.ring} />)}
        {sources.map((src, i) => { const a = angleOf(i); return <line key={src} x1={C} y1={C} x2={C + Math.cos(a) * (R + 4)} y2={C + Math.sin(a) * (R + 4)} className={css.spoke} /> })}
        <g className={css.sweep} aria-hidden="true"><path d={`M${C} ${C} L${C + R} ${C} A${R} ${R} 0 0 0 ${C + R * Math.cos(-0.7)} ${C + R * Math.sin(-0.7)} Z`} fill="url(#sigSweep)" /></g>
        {sources.map((src, i) => { const a = angleOf(i) + Math.PI / n; const x = C + Math.cos(a) * (R + 22); const y = C + Math.sin(a) * (R + 22); return <text key={'t' + src} x={x} y={y} className={css.srcLabel} textAnchor={Math.cos(a) > 0.3 ? 'start' : Math.cos(a) < -0.3 ? 'end' : 'middle'} dominantBaseline="middle">{shortSource(src)}</text> })}
        {[1, 0.7, 0.4].map((k, i) => <text key={'l' + k} x={C + 4} y={C - R * k - 3} className={css.ringLabel}>{['<60', '60-80', '>80'][i]}</text>)}
        <circle cx={C} cy={C} r="22" className={css.core} />
        <text x={C} y={C} className={css.coreLabel} textAnchor="middle" dominantBaseline="middle">{t('sig.radar.center')}</text>
        {pts.map(({ s, x, y }) => {
          const r = s.severity === 'urgent' ? 8 : s.severity === 'watch' ? 6.5 : 5.5
          return (
            <g key={s.id} role="button" tabIndex={0} aria-label={`${loc(s.title, lang)}, ${s.relevance}`} className={css.dot} data-sev={s.severity} data-on={hover === s.id || undefined}
              onMouseEnter={() => { setHover(s.id) }} onMouseLeave={() => { setHover(null) }} onFocus={() => { setHover(s.id) }} onBlur={() => { setHover(null) }}
              onClick={() => { onOpen(s.id) }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(s.id) } }}>
              <circle cx={x} cy={y} r={r + 5} className={css.halo} fill={SEV_COLOR[s.severity]} />
              <circle cx={x} cy={y} r={r} className={css.core2} fill={SEV_COLOR[s.severity]} fillOpacity={s.saved ? 1 : 0.85} />
            </g>
          )
        })}
      </svg>
      {tip && (
        <div className={css.tip} role="status" style={{ left: `${((tip.x + 60) / (C * 2 + 120)) * 100}%`, top: `${(tip.y / (C * 2)) * 100}%` }}>
          <strong>{loc(tip.s.title, lang)}</strong>
          <span>{tip.s.source} · {t('sig.rel', { n: tip.s.relevance })}</span>
        </div>
      )}
    </div>
  )
}

function StorySheet({ id }: { id: string }) {
  const t = useT()
  const lang = useLang()
  const zh = lang === 'zh'
  const f = useFormat()
  const spaceId = useStore((x) => x.currentSpaceId)
  const s = useStore((x) => x.c.stories.find((y) => y.id === id))
  const task = useStore((x) => (s?.taskId ? x.c.tasks.find((y) => y.id === s.taskId) : undefined))
  const projects = useStore((x) => x.c.projects.filter((p) => p.spaceId === spaceId && !p.deletedAt && p.state === 'active'))
  const residents = useStore((x) => x.c.residents.filter((r) => r.spaceId === spaceId && !r.deletedAt && r.state !== 'archived'))
  const objectives = useStore((x) => x.c.objectives.filter((o) => o.spaceId === spaceId && !o.deletedAt))
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '')
  const [agentId, setAgentId] = useState(residents[0]?.id ?? '')
  const [goalId, setGoalId] = useState(objectives[0]?.id ?? '')
  const [busy, setBusy] = useState<string | null>(null)
  const close = (): void => { navigate(ROUTES.signals) }
  const run = async (k: string, fn: () => Promise<unknown>): Promise<void> => { setBusy(k); try { await fn() } catch (e) { reportError(e, () => { void run(k, fn) }) } finally { setBusy(null) } }
  return (
    <Sheet open onClose={close} title={s ? loc(s.title, lang) : t('sig.title')} width={520}
      footer={s ? <>
        <Button variant="ghost" icon={<IconTrash size={14} />} loading={busy === 'dismiss'} onClick={() => {
          void run('dismiss', async () => {
            const { undoToken } = await actions.signalsExt.dismiss(s.id)
            close()
            toastUndo(zh ? '已忽略该信号' : 'Signal dismissed', undoToken)
          })
        }}>{zh ? '忽略信号' : 'Dismiss'}</Button>
        <Button icon={<IconStar size={14} />} loading={busy === 'save'} aria-pressed={s.saved} onClick={() => { void run('save', () => actions.signalsPage.save(s.id, !s.saved)) }}>{s.saved ? t('sig.unsave') : t('sig.save')}</Button>
        {task ? <Button variant="accent" onClick={() => { navigate(`${ROUTES.work}/task/${task.id}`) }}>{t('sig.openTask', { key: task.key })}</Button>
          : <Button variant="accent" icon={<IconPlus size={14} />} loading={busy === 'task'} onClick={() => {
            void run('task', async () => {
              const tk = await actions.signalsExt.makeTask(s.id, { projectId: projectId || undefined, assigneeId: agentId || undefined })
              toast({ title: t('sig.taskMade', { key: tk.key }), tone: 'success', action: { label: t('sig.open'), onClick: () => { navigate(`${ROUTES.work}/task/${tk.id}`) } } })
            })
          }}>{t('sig.makeTask')}</Button>}
      </> : null}>
      <SheetStates>
        {!s ? <EmptyState illustration="error" title={t('sig.missing')} body={t('sig.missingBody')} /> : (
          <div className={css.detail}>
            <div className={css.meta}><span className={css.sevTag} style={{ '--c': SEV_COLOR[s.severity] } as React.CSSProperties}>{t('sig.sev.' + s.severity)}</span><span>{s.source}</span><span className={css.num}>{t('sig.rel', { n: s.relevance })}</span><span>{f.date(s.at, 'datetime')}</span></div>
            <p className={css.body}>{loc(s.summary, lang)}</p>
            <p className={css.why}>{t('sig.why', { n: s.relevance })}</p>

            <div className={css.triageBox}>
              <h4 className={css.triageTitle}>{zh ? '信号处置与行动流转' : 'Signal triage & actions'}</h4>
              {task ? (
                <div className={css.linkedTask}>
                  <span>{zh ? `已关联任务 ${task.key}：${loc(task.title, lang)}` : `Linked task ${task.key}: ${loc(task.title, lang)}`}</span>
                  <Button size="sm" variant="ghost" onClick={() => { navigate(`${ROUTES.work}/task/${task.id}`) }}>{t('sig.open')}</Button>
                </div>
              ) : (
                <div className={css.triageGrid}>
                  <Field label={zh ? '归属项目' : 'Target project'}>
                    <Select
                      value={projectId}
                      onChange={setProjectId}
                      options={[
                        { value: '', label: zh ? '未归属项目（空间任务）' : 'No project (space task)' },
                        ...projects.map((p) => ({ value: p.id, label: `${p.key} · ${loc(p.name, lang)}` })),
                      ]}
                    />
                  </Field>
                  <Field label={zh ? '指派智能体' : 'Assign agent'}>
                    <Select
                      value={agentId}
                      onChange={setAgentId}
                      options={[
                        { value: '', label: zh ? '暂不指派' : 'Unassigned' },
                        ...residents.map((r) => ({ value: r.id, label: loc(r.name, lang) })),
                      ]}
                    />
                  </Field>
                </div>
              )}

              <div className={css.triageActions}>
                <Button
                  size="sm"
                  icon={<IconSparkle size={13} />}
                  onClick={() => {
                    const targetAgent = agentId || residents[0]?.id || 'a-weft'
                    navigate(`/session/new?creator=agent&resident=${targetAgent}`)
                    toast({ title: zh ? '已发起智能体专项调研会话' : 'Agent investigation session started', tone: 'info' })
                  }}
                >
                  {zh ? '派发智能体深度调研' : 'Dispatch agent to investigate'}
                </Button>
                {objectives.length > 0 && (
                  <div className={css.goalFlagRow}>
                    <Select
                      aria-label={zh ? '选择关联目标' : 'Select objective'}
                      value={goalId}
                      onChange={setGoalId}
                      options={objectives.map((o) => ({ value: o.id, label: loc(o.title, lang) }))}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<IconAlertCircle size={13} />}
                      loading={busy === 'goal'}
                      onClick={() => {
                        if (!goalId) return
                        void run('goal', async () => {
                          await actions.signalsExt.flagGoalRisk(s.id, goalId)
                          toast({
                            title: zh ? '已将该目标标记为「存在风险」' : 'Objective flagged as at risk',
                            tone: 'warn',
                            action: { label: zh ? '查看目标' : 'View goals', onClick: () => { navigate(ROUTES.goals) } },
                          })
                        })
                      }}
                    >
                      {zh ? '标记目标风险' : 'Flag goal risk'}
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </SheetStates>
    </Sheet>
  )
}

function Sources({ all }: { all: string[] }) {
  const t = useT()
  const cfg = useSources()
  const [name, setName] = useState('')
  const close = (): void => { navigate(ROUTES.signals) }
  const custom = cfg.filter((c) => c.custom)
  const list = [...all, ...custom.map((c) => c.id).filter((x) => !all.includes(x))]
  return (
    <Dialog open onClose={close} title={t('sig.sources')} description={t('sig.sources.sub')} size="md" footer={<Button variant="primary" onClick={close}>{t('common.done')}</Button>}>
      <div className={css.srcList}>
        <Notice tone="info">{t('sig.sources.gap')}</Notice>
        {list.map((id) => {
          const c = cfg.find((x) => x.id === id)
          return (
            <div key={id} className={css.srcRow}>
              <Switch checked={!(c?.muted ?? false)} onChange={(v) => { sourcesStore.setMuted(id, !v) }} label={id} />
              {c?.custom && <Button size="sm" variant="ghost" iconOnly icon={<IconTrash size={14} />} aria-label={t('common.delete')} onClick={() => { sourcesStore.remove(id) }} />}
            </div>
          )
        })}
        <form className={css.addRow} onSubmit={(e) => { e.preventDefault(); const v = name.trim(); if (v) { sourcesStore.add(v); setName('') } }}>
          <Field label={t('sig.sources.add')}><TextInput value={name} placeholder={t('sig.sources.ph')} onChange={(e) => { setName(e.target.value) }} /></Field>
          <Button type="submit" variant="ghost" icon={<IconPlus size={14} />} disabled={!name.trim()}>{t('sig.sources.addBtn')}</Button>
        </form>
      </div>
    </Dialog>
  )
}

export function Signals({ params }: ScreenProps) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const all = useStore((s) => s.c.stories)
  const spaceId = useStore((s) => s.currentSpaceId)
  const cfg = useSources()
  const [src, setSrc] = useState('all')
  const [sev, setSev] = useState('all')
  const [minRel, setMinRel] = useState('0')
  const [saved, setSaved] = useState(false)
  const stories = useMemo(() => all.filter((s) => s.spaceId === spaceId && !s.deletedAt), [all, spaceId])
  const sourceIds = useMemo(() => [...new Set(stories.map((s) => s.source))], [stories])
  const muted = new Set(cfg.filter((c) => c.muted).map((c) => c.id))
  const shown = useMemo(() => stories.filter((s) => !muted.has(s.source) && (src === 'all' || s.source === src) && (sev === 'all' || s.severity === sev) && s.relevance >= Number(minRel) && (!saved || s.saved)).sort((a, b) => b.relevance - a.relevance), [stories, src, sev, minRel, saved, cfg])
  const counts = { urgent: shown.filter((s) => s.severity === 'urgent').length, watch: shown.filter((s) => s.severity === 'watch').length }
  const avgRel = shown.length === 0 ? 0 : Math.round(shown.reduce((a, s) => a + s.relevance, 0) / shown.length)
  const perDay = Array.from({ length: 10 }, (_, i) => shown.filter((s) => Math.floor((Date.now() - s.at) / (864e5 / 2)) === 9 - i).length + 1 + (i % 4) * 0.4)
  const hash = location.hash
  const openId = hash.includes('/signals/story/') ? params['id'] : undefined
  const showSources = hash.includes('/signals/sources')
  const open = (id: string): void => { navigate(`${ROUTES.signals}/story/${id}`) }
  return (
    <Page title={t('sig.title')} subtitle={t('sig.subtitle', { n: shown.length })} actions={<Button icon={<IconSettings size={14} />} onClick={() => { navigate(ROUTES.signals + '/sources') }}>{t('sig.sources')}</Button>}>
      <StateGate isEmpty={stories.length === 0} skeleton={<LayoutSkeleton kpis={4} blocks={[1, 3]} />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}
        empty={<EmptyState illustration="signals" title={t('sig.empty.title')} body={t('sig.empty.body')} primary={<Button onClick={() => { navigate(ROUTES.signals + '/sources') }}>{t('sig.sources')}</Button>} />}>
        <BentoGrid className={kpiBand.band ?? ''}>
          <BentoCell bare><KpiCard label={t('sig.kpi.urgent')} value={counts.urgent} delta={counts.urgent > 0 ? { text: t('sig.kpi.needsLook'), tone: 'bad' } : { text: t('sig.kpi.calm'), tone: 'good' }} chart={<Sparkline data={perDay} height={32} tone="bad" />} /></BentoCell>
          <BentoCell bare><KpiCard label={t('sig.kpi.watch')} value={counts.watch} comparison={t('sig.kpi.watchBody')} chart={<Sparkline data={perDay.map((v, i) => v + (i % 3))} height={32} color="amber" />} /></BentoCell>
          <BentoCell bare><KpiCard label={t('sig.kpi.avg')} value={avgRel} chartPlacement="end" comparison={t('sig.kpi.avgBody')} chart={<RadialProgress value={avgRel} size={64} thickness={7} from="sky" to="indigo" ariaLabel={t('sig.kpi.avg')} />} /></BentoCell>
          <BentoCell bare><KpiCard label={t('sig.kpi.tasks')} value={shown.filter((s) => s.taskId).length} unit={`/ ${shown.length}`} comparison={t('sig.kpi.tasksBody')} chart={<Sparkline data={perDay.map((v, i) => v * 0.6 + i * 0.2)} height={32} tone="good" />} /></BentoCell>
        </BentoGrid>
        <div className={css.filters}>
          <Select className={css.filterMenu} aria-label={lang === 'zh' ? '按级别筛选' : 'Filter by severity'} value={sev} onChange={setSev} options={[{ value: 'all', label: lang === 'zh' ? '全部级别' : 'All severities' }, { value: 'urgent', label: t('sig.sev.urgent') }, { value: 'watch', label: t('sig.sev.watch') }, { value: 'info', label: t('sig.sev.info') }]} />
          <Select className={css.filterMenu} aria-label={t('sig.filter.source')} value={src} onChange={setSrc} options={[{ value: 'all', label: t('sig.filter.allSources') }, ...sourceIds.map((x) => ({ value: x, label: x }))]} />
          <Select className={css.filterMenu} aria-label={t('sig.filter.rel')} value={minRel} onChange={setMinRel} options={[{ value: '0', label: t('sig.rel.any') }, { value: '60', label: t('sig.rel.min', { n: 60 }) }, { value: '80', label: t('sig.rel.min', { n: 80 }) }]} />
          <Switch checked={saved} onChange={setSaved} label={t('sig.filter.saved')} />
        </div>
        <div className={css.layout}>
          <div className={css.side}>
            <Card as="section" aria-label={t('sig.radar')}>
              <CardHeader title={t('sig.radar')} subtitle={t('sig.radar.sub')} />
              <CardBody>
                <Radar stories={shown} sources={sourceIds} onOpen={open} />
                <ul className={css.legend}>{(['urgent', 'watch', 'info'] as const).map((k) => <li key={k}><i style={{ '--c': SEV_COLOR[k] } as React.CSSProperties} />{t('sig.sev.' + k)}</li>)}</ul>
              </CardBody>
            </Card>
            <Card>
              <CardHeader title={t('sig.bySource')} />
              <CardBody><BarList items={sourceIds.map((id) => ({ id, label: id, value: shown.filter((s) => s.source === id).length }))} limit={6} format={(v) => String(v)} onItemClick={(i) => { setSrc(src === i.id ? 'all' : i.id) }} /></CardBody>
            </Card>
          </div>
          <section className={css.feed} aria-label={t('sig.feed')}>
            {shown.length === 0 ? <EmptyState illustration="search-none" title={t('sig.none.title')} body={t('sig.none.body')} primary={<Button onClick={() => { setSrc('all'); setSev('all'); setMinRel('0'); setSaved(false) }}>{t('sig.clear')}</Button>} /> : (
              <ul>{shown.map((s) => (
                <li key={s.id}>
                  <button type="button" className={css.story} data-sev={s.severity} onClick={() => { open(s.id) }}>
                    <span className={css.srcTile} style={catStyle(catOfSource(s.source))} aria-hidden="true">{s.source.charAt(0).toUpperCase()}</span>
                    <span className={css.storyMain}>
                      <span className={css.storyTop}><span className={css.sevPill} data-sev={s.severity}>{t('sig.sev.' + s.severity)}</span><span className={css.storyMeta}>{s.source} · {f.date(s.at, 'datetime')}</span></span>
                      <strong>{loc(s.title, lang)}</strong>
                      <span className={css.storySum}>{loc(s.summary, lang)}</span>
                      {(s.taskId || s.saved) && <span className={css.storyTags}>{s.saved && <span className={css.tag}><IconStar size={12} />{t('sig.save')}</span>}{s.taskId && <span className={css.tag}>{t('sig.hasTask')}</span>}</span>}
                    </span>
                    <span className={css.rel}><RadialProgress value={s.relevance} size={44} thickness={5} from={s.severity === 'urgent' ? 'rose' : s.severity === 'watch' ? 'amber' : 'sky'} to={s.severity === 'urgent' ? 'orange' : s.severity === 'watch' ? 'orange' : 'indigo'} label={String(s.relevance)} ariaLabel={t('sig.rel', { n: s.relevance })} /></span>
                  </button>
                </li>
              ))}</ul>
            )}
          </section>
        </div>
      </StateGate>
      {openId && <StorySheet id={openId} />}
      {showSources && <Sources all={sourceIds} />}
    </Page>
  )
}
