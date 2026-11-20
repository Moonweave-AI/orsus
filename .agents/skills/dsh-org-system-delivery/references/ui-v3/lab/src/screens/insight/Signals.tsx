/**
 * Signals (G1): radar plus story feed, source and relevance filters, story sheet (save, make task), and source
 * configuration (be-gap, local). Routes: /signals, /signals/story/:id, /signals/sources.
 */
import { useMemo, useState } from 'react'
import { Button, Dialog, EmptyState, Field, IconStar, IconCheck, IconPlus, IconRadar, IconSettings, IconTrash, Notice, Select, Sheet, Switch, TextInput, toast } from '../../ds/index.ts'
import { actions, useStore, type Story } from '../../store/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate } from '../../app/router.ts'
import { clearForcedState } from '../../app/screenState.tsx'
import { ROUTES } from '../../app/routes.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { reportError, SheetStates } from '../automation/parts.tsx'
import { sourcesStore, useSources } from './sources.ts'
import './i18n.ts'
import css from './signals.module.css'

const SEV_COLOR = { urgent: 'var(--dsx-danger)', watch: 'var(--dsx-warn)', info: 'var(--dsx-info)' } as const

function Radar({ stories, sources, onOpen }: { stories: Story[]; sources: string[]; onOpen: (id: string) => void }) {
  const t = useT()
  const lang = useLang()
  const R = 140
  const pts = stories.map((s) => {
    const si = Math.max(0, sources.indexOf(s.source))
    const jitter = (s.id.charCodeAt(s.id.length - 1) % 7) / 7 - 0.5
    const a = ((si + 0.5 + jitter * 0.6) / Math.max(1, sources.length)) * Math.PI * 2 - Math.PI / 2
    const r = R * (1 - s.relevance / 100) * 0.9 + 14
    return { s, x: 160 + Math.cos(a) * r, y: 160 + Math.sin(a) * r }
  })
  return (
    <svg className={css.radar} viewBox="0 0 320 320" role="group" aria-label={t('sig.radar')}>
      {[1, 0.7, 0.4].map((k, i) => <circle key={k} cx="160" cy="160" r={R * k} className={css.ring} />)}
      <text x="160" y="160" className={css.ringLabel} textAnchor="middle" dominantBaseline="middle">{t('sig.radar.center')}</text>
      {[1, 0.7, 0.4].map((k, i) => <text key={'l' + k} x="160" y={160 - R * k - 3} className={css.ringLabel} textAnchor="middle">{['<60', '60-80', '>80'][i]}</text>)}
      {pts.map(({ s, x, y }) => (
        <g key={s.id} role="button" tabIndex={0} aria-label={`${loc(s.title, lang)}, ${s.relevance}`} className={css.dot} onClick={() => { onOpen(s.id) }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(s.id) } }}>
          <circle cx={x} cy={y} r={s.severity === 'urgent' ? 9 : 7} fill={SEV_COLOR[s.severity]} fillOpacity={s.saved ? 1 : 0.75} />
          <title>{loc(s.title, lang)}</title>
        </g>
      ))}
    </svg>
  )
}

function StorySheet({ id }: { id: string }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const s = useStore((x) => x.c.stories.find((y) => y.id === id))
  const task = useStore((x) => (s?.taskId ? x.c.tasks.find((y) => y.id === s.taskId) : undefined))
  const [busy, setBusy] = useState<string | null>(null)
  const close = (): void => { navigate(ROUTES.signals) }
  const run = async (k: string, fn: () => Promise<unknown>): Promise<void> => { setBusy(k); try { await fn() } catch (e) { reportError(e, () => { void run(k, fn) }) } finally { setBusy(null) } }
  return (
    <Sheet open onClose={close} title={s ? loc(s.title, lang) : t('sig.title')} width={480}
      footer={s ? <>
        <Button icon={<IconStar size={14} />} loading={busy === 'save'} aria-pressed={s.saved} onClick={() => { void run('save', () => actions.signalsPage.save(s.id, !s.saved)) }}>{s.saved ? t('sig.unsave') : t('sig.save')}</Button>
        {task ? <Button variant="accent" onClick={() => { navigate(`${ROUTES.work}/task/${task.id}`) }}>{t('sig.openTask', { key: task.key })}</Button>
          : <Button variant="accent" icon={<IconPlus size={14} />} loading={busy === 'task'} onClick={() => { void run('task', async () => { const tk = await actions.signalsExt.makeTask(s.id); toast({ title: t('sig.taskMade', { key: tk.key }), tone: 'success', action: { label: t('sig.open'), onClick: () => { navigate(`${ROUTES.work}/task/${tk.id}`) } } }) }) }}>{t('sig.makeTask')}</Button>}
      </> : null}>
      <SheetStates>
        {!s ? <EmptyState icon={<IconRadar size={20} />} title={t('sig.missing')} body={t('sig.missingBody')} /> : (
          <div className={css.detail}>
            <div className={css.meta}><span className={css.sevTag} style={{ '--c': SEV_COLOR[s.severity] } as React.CSSProperties}>{t('sig.sev.' + s.severity)}</span><span>{s.source}</span><span className={css.num}>{t('sig.rel', { n: s.relevance })}</span><span>{f.date(s.at, 'datetime')}</span></div>
            <p className={css.body}>{loc(s.summary, lang)}</p>
            <Notice tone="info">{t('sig.why', { n: s.relevance })}</Notice>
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
        <Notice tone="warn">{t('sig.sources.gap')}</Notice>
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
          <Button type="submit" icon={<IconPlus size={14} />} disabled={!name.trim()}>{t('sig.sources.addBtn')}</Button>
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
  const [minRel, setMinRel] = useState('0')
  const [saved, setSaved] = useState(false)
  const stories = useMemo(() => all.filter((s) => s.spaceId === spaceId && !s.deletedAt), [all, spaceId])
  const sourceIds = useMemo(() => [...new Set(stories.map((s) => s.source))], [stories])
  const muted = new Set(cfg.filter((c) => c.muted).map((c) => c.id))
  const shown = useMemo(() => stories.filter((s) => !muted.has(s.source) && (src === 'all' || s.source === src) && s.relevance >= Number(minRel) && (!saved || s.saved)).sort((a, b) => b.relevance - a.relevance), [stories, src, minRel, saved, cfg])
  const hash = location.hash
  const openId = hash.includes('/signals/story/') ? params['id'] : undefined
  const showSources = hash.includes('/signals/sources')
  const open = (id: string): void => { navigate(`${ROUTES.signals}/story/${id}`) }
  return (
    <Page title={t('sig.title')} subtitle={t('sig.subtitle', { n: shown.length })} actions={<Button icon={<IconSettings size={14} />} onClick={() => { navigate(ROUTES.signals + '/sources') }}>{t('sig.sources')}</Button>}>
      <StateGate isEmpty={stories.length === 0} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}
        empty={<EmptyState icon={<IconRadar size={20} />} title={t('sig.empty.title')} body={t('sig.empty.body')} primary={<Button onClick={() => { navigate(ROUTES.signals + '/sources') }}>{t('sig.sources')}</Button>} />}>
        <div className={css.filters}>
          <Select aria-label={t('sig.filter.source')} value={src} onChange={setSrc} options={[{ value: 'all', label: t('sig.filter.allSources') }, ...sourceIds.map((x) => ({ value: x, label: x }))]} />
          <Select aria-label={t('sig.filter.rel')} value={minRel} onChange={setMinRel} options={[{ value: '0', label: t('sig.rel.any') }, { value: '60', label: t('sig.rel.min', { n: 60 }) }, { value: '80', label: t('sig.rel.min', { n: 80 }) }]} />
          <Switch checked={saved} onChange={setSaved} label={t('sig.filter.saved')} />
        </div>
        <div className={css.layout}>
          <section className={css.radarWrap} aria-label={t('sig.radar')}>
            <Radar stories={shown} sources={sourceIds} onOpen={open} />
            <ul className={css.legend}>{(['urgent', 'watch', 'info'] as const).map((k) => <li key={k}><i style={{ '--c': SEV_COLOR[k] } as React.CSSProperties} />{t('sig.sev.' + k)}</li>)}</ul>
          </section>
          <section className={css.feed} aria-label={t('sig.feed')}>
            {shown.length === 0 ? <EmptyState icon={<IconCheck size={20} />} title={t('sig.none.title')} body={t('sig.none.body')} primary={<Button onClick={() => { setSrc('all'); setMinRel('0'); setSaved(false) }}>{t('sig.clear')}</Button>} /> : (
              <ul>{shown.map((s) => (
                <li key={s.id}>
                  <button type="button" className={css.story} onClick={() => { open(s.id) }}>
                    <span className={css.sevBar} style={{ '--c': SEV_COLOR[s.severity] } as React.CSSProperties} aria-hidden="true" />
                    <span className={css.storyMain}>
                      <strong>{loc(s.title, lang)}</strong>
                      <span className={css.storySum}>{loc(s.summary, lang)}</span>
                      <span className={css.storyMeta}>{s.source} · {f.date(s.at, 'datetime')}{s.taskId ? ' · ' + t('sig.hasTask') : ''}</span>
                    </span>
                    <span className={css.rel}>{s.relevance}{s.saved && <IconStar size={12} />}</span>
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
