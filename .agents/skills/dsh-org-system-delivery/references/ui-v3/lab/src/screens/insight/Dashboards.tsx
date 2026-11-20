/**
 * Dashboards (G2): list, create, add and arrange cards (stat strip, line, bar, donut, heatmap), rewrite the summary,
 * share and delete with undo. Routes: /dashboards, /dashboards/new, /dashboards/:id.
 */
import { useEffect, useMemo, useState } from 'react'
import { Avatar, Button, Dialog, EmptyState, Field, IconAlertCircle, IconArrowDown, IconArrowUp, IconChart, IconCheck, IconClose, IconCopy, IconEdit, IconGlobe, IconPlus, IconSparkle, IconTrash, RadioGroup, Select, StatStrip, Switch, TextInput, Tooltip, toast, type StatItem } from '../../ds/index.ts'
import { actions, useStore, store, type DashCard, type Dashboard } from '../../store/index.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate } from '../../app/router.ts'
import { clearForcedState } from '../../app/screenState.tsx'
import { toastUndo } from '../../app/undo.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import { BarChart, Donut, Heatmap, LineChart } from '../../domain/client-ui-goals-dashboards/Charts.tsx'
import { ActionMenu } from '../work/ActionMenu.tsx'
import { reportError } from '../automation/parts.tsx'
import './i18n.ts'
import css from './dashboards.module.css'

type ChartKind = NonNullable<DashCard['chart']>
const NAMES_EN = ['Warp', 'Spindle', 'Weft', 'Bobbin', 'Shuttle']
const NAMES_ZH = ['经线', '纱锭', '纬线', '梭芯', '飞梭']

/** Metric sources a card can show; data is generated deterministically for the prototype. */
const SOURCES: { id: string; en: string; zh: string; unit: string; base: number; stat: string; partsEn: string[]; partsZh: string[] }[] = [
  { id: 'tasks', en: 'Tasks done', zh: '已完成任务', unit: '', base: 6, stat: '9', partsEn: ['Atlas 2.0', 'Billing', 'Research', 'Q4 close', 'Growth'], partsZh: ['Atlas 2.0', '计费', '客户研究', 'Q4 结账', '增长'] },
  { id: 'signups', en: 'Qualified signups', zh: '合格注册', unit: '', base: 150, stat: '175', partsEn: ['Content', 'Partners', 'Direct', 'Referral', 'Paid'], partsZh: ['内容', '合作伙伴', '直接访问', '推荐', '付费'] },
  { id: 'spend', en: 'Agent spend', zh: '智能体开销', unit: '$', base: 40, stat: '$562', partsEn: NAMES_EN, partsZh: NAMES_ZH },
  { id: 'builds', en: 'Builds per day', zh: '每日构建数', unit: '', base: 14, stat: '14', partsEn: ['Passed', 'Retried', 'Failed', 'Cancelled', 'Skipped'], partsZh: ['通过', '重试', '失败', '已取消', '已跳过'] },
  { id: 'traffic', en: 'Traffic', zh: '流量', unit: '', base: 900, stat: '12.4k', partsEn: ['Search', 'Direct', 'Social', 'Referral', 'Email'], partsZh: ['搜索', '直接访问', '社交', '引荐', '邮件'] },
]
const series = (base: number, n: number, seed: number): number[] => Array.from({ length: n }, (_, i) => Math.max(1, Math.round(base * (1 + Math.sin((i + seed) / 1.9) * 0.22 + (i / n) * 0.25 + ((i * 7 + seed) % 5) * 0.02))))

function defaultChart(c: DashCard): ChartKind { return c.chart ?? (c.kind === 'list' ? 'donut' : c.id.endsWith('3') || c.id.endsWith('5') ? (c.id.endsWith('5') ? 'line' : 'bar') : 'line') }

function CardBody({ c, lang }: { c: DashCard; lang: 'en' | 'zh' }) {
  const kind = defaultChart(c)
  const labels = c.labels ?? (c.kind === 'list' ? (lang === 'zh' ? NAMES_ZH : NAMES_EN).slice(0, c.data.length) : undefined)
  if (kind === 'bar') return <BarChart data={c.data} labels={labels} {...(c.unit ? { unit: '' } : {})} />
  if (kind === 'donut') return <Donut data={c.data} labels={labels} unit={c.unit ?? ''} />
  if (kind === 'heatmap') return <Heatmap data={c.data} />
  return <LineChart data={c.data} labels={labels} />
}

function AddCard({ open, onClose, onAdd }: { open: boolean; onClose: () => void; onAdd: (c: DashCard) => Promise<void> }) {
  const t = useT()
  const lang = useLang()
  const [type, setType] = useState<'stat' | ChartKind>('line')
  const [src, setSrc] = useState('tasks')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setType('line'); setSrc('tasks'); setTitle('') } }, [open])
  const source = SOURCES.find((x) => x.id === src) ?? (SOURCES[0] as (typeof SOURCES)[number])
  const submit = async (): Promise<void> => {
    setBusy(true)
    const name = title.trim() || (lang === 'zh' ? source.zh : source.en)
    const n = type === 'heatmap' ? 28 : type === 'donut' ? 5 : type === 'bar' ? 7 : 14
    const card = actions.dashboardExt.newCard(type === 'stat'
      ? { kind: 'stat', title: name, value: source.stat, ...(source.unit ? {} : {}), delta: '+8%', data: series(source.base, 12, src.length) }
      : { kind: 'chart', chart: type, title: name, value: source.stat, data: type === 'donut' ? [41, 28, 17, 9, 5].map((v) => Math.round(v * source.base / 10)) : series(source.base, n, src.length), ...(type === 'donut' ? { labels: lang === 'zh' ? source.partsZh : source.partsEn } : {}) })
    try { await onAdd(card); onClose() } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onClose={onClose} title={t('dash.add.title')} description={t('dash.add.sub')} size="md"
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} onClick={() => { void submit() }}>{t('dash.add.confirm')}</Button></>}>
      <div className={css.form}>
        <RadioGroup name="card-type" label={t('dash.add.type')} appearance="card" orientation="horizontal" value={type} onChange={(v) => { setType(v as typeof type) }}
          options={(['stat', 'line', 'bar', 'donut', 'heatmap'] as const).map((k) => ({ value: k, label: t('dash.type.' + k) }))} />
        <Field label={t('dash.add.source')}><Select value={src} onChange={setSrc} options={SOURCES.map((s) => ({ value: s.id, label: lang === 'zh' ? s.zh : s.en }))} /></Field>
        <Field label={t('dash.add.name')} help={t('dash.add.nameHelp')}><TextInput value={title} placeholder={lang === 'zh' ? source.zh : source.en} onChange={(e) => { setTitle(e.target.value) }} /></Field>
      </div>
    </Dialog>
  )
}

function ShareDialog({ d, open, onClose }: { d: Dashboard; open: boolean; onClose: () => void }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const link = `https://space.cantilune.app/d/${d.id}`
  const set = async (shared: boolean): Promise<void> => { setBusy(true); try { await actions.dashboardPage.save(d.id, { shared }); toast({ title: t(shared ? 'dash.share.on' : 'dash.share.off'), tone: 'info' }) } catch (e) { reportError(e) } finally { setBusy(false) } }
  return (
    <Dialog open={open} onClose={onClose} title={t('dash.share.title')} description={t('dash.share.sub')} size="sm" footer={<Button variant="primary" onClick={onClose}>{t('common.done')}</Button>}>
      <div className={css.form}>
        <Switch checked={d.shared} disabled={busy} onChange={(v) => { void set(v) }} label={t('dash.share.switch')} description={t('dash.share.switchHelp')} />
        {d.shared && <div className={css.linkRow}><TextInput readOnly aria-label={t('dash.share.link')} value={link} onFocus={(e) => { e.currentTarget.select() }} /><Button icon={<IconCopy size={14} />} onClick={() => { try { void navigator.clipboard.writeText(link) } catch (e) { void e /* clipboard unavailable: the link stays selectable */ } toast({ title: t('common.copied'), tone: 'success' }) }}>{t('common.copy')}</Button></div>}
      </div>
    </Dialog>
  )
}

function Detail({ id }: { id: string }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const d = useStore((s) => s.c.dashboards.find((x) => x.id === id))
  const [arrange, setArrange] = useState(false)
  const [adding, setAdding] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [name, setName] = useState('')
  useEffect(() => { if (d) setName(loc(d.name, lang)) }, [d?.revision, d?.id, lang])
  const back = (): void => { navigate(ROUTES.dashboards) }
  if (!d) return <Page title={t('dash.title')}><EmptyState icon={<IconAlertCircle size={20} />} title={t('dash.missing')} body={t('dash.missingBody')} primary={<Button onClick={back}>{t('dash.back')}</Button>} /></Page>
  const run = async (key: string, fn: () => Promise<unknown>): Promise<void> => { setBusy(key); try { await fn() } catch (e) { reportError(e, () => { void run(key, fn) }) } finally { setBusy(null) } }
  const saveCards = (cards: DashCard[]): Promise<unknown> => actions.dashboardPage.save(d.id, { cards })
  const move = (i: number, dir: -1 | 1): void => { const cards = [...d.cards]; const j = i + dir; if (j < 0 || j >= cards.length) return; [cards[i], cards[j]] = [cards[j] as DashCard, cards[i] as DashCard]; void run('move', () => saveCards(cards)) }
  const remove = (c: DashCard): void => { const prev = d.cards; void run('rm', async () => { await saveCards(d.cards.filter((x) => x.id !== c.id)); toast({ title: t('dash.card.removed'), tone: 'info', durationMs: 8000, action: { label: t('common.undo'), onClick: () => { void actions.dashboardPage.save(d.id, { cards: prev }) } } }) }) }
  const del = async (): Promise<void> => { try { const { undoToken } = await actions.dashboardExt.remove(d.id); back(); toastUndo(t('dash.deleted', { name: loc(d.name, lang) }), undoToken) } catch (e) { reportError(e, () => { void del() }) } }
  const stats = d.cards.filter((c) => c.kind === 'stat')
  const others = d.cards.filter((c) => c.kind !== 'stat')
  const items: StatItem[] = stats.map((c) => { const d2 = c.delta; const bad = d2?.startsWith('-') && !/bug|缺陷/i.test(loc(c.title, lang)) ; return { label: loc(c.title, lang), value: c.value, ...(c.unit ? { unit: c.unit } : {}), ...(d2 ? { delta: { text: d2, tone: (bad ? 'bad' : 'good') as 'bad' | 'good', direction: (d2.startsWith('-') ? 'down' : 'up') as 'up' | 'down' } } : {}), spark: c.data } })
  const cardActions = (c: DashCard, i: number) => arrange && (
    <span className={css.arr}>
      <Button size="sm" variant="ghost" iconOnly icon={<IconArrowUp size={14} />} aria-label={t('dash.card.up', { name: loc(c.title, lang) })} disabled={i === 0} onClick={() => { move(i, -1) }} />
      <Button size="sm" variant="ghost" iconOnly icon={<IconArrowDown size={14} />} aria-label={t('dash.card.down', { name: loc(c.title, lang) })} disabled={i === d.cards.length - 1} onClick={() => { move(i, 1) }} />
      <Button size="sm" variant="ghost" iconOnly icon={<IconClose size={14} />} aria-label={t('dash.card.remove', { name: loc(c.title, lang) })} onClick={() => { remove(c) }} />
    </span>
  )
  return (
    <Page title={loc(d.name, lang)} breadcrumb={[{ label: t('dash.title'), onClick: back }, { label: loc(d.name, lang) }]}
      subtitle={<span className={css.sub}>{d.shared ? <span className={css.shared}><IconGlobe size={12} />{t('dash.shared')}</span> : <span>{t('dash.private')}</span>}<span>{t('dash.updated', { when: relativeTime(d.updatedAt, f.lang) })}</span></span>}
      actions={<>
        <Button icon={<IconGlobe size={14} />} onClick={() => { setSharing(true) }}>{t('dash.share')}</Button>
        <Button variant={arrange ? 'secondary' : 'secondary'} icon={arrange ? <IconCheck size={14} /> : <IconEdit size={14} />} aria-pressed={arrange} onClick={() => { setArrange(!arrange) }}>{arrange ? t('common.done') : t('dash.arrange')}</Button>
        <Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { setAdding(true) }}>{t('dash.add')}</Button>
        <ActionMenu label={t('common.more')} items={[{ id: 'del', label: t('dash.delete'), icon: <IconTrash size={14} />, danger: true, onSelect: () => { void del() } }]} />
      </>}>
      <StateGate isEmpty={false} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} empty={null}>
        <section className={css.summary} aria-label={t('dash.summary')}>
          <Avatar kind="agent" name="Weft" size={24} />
          <p>{loc(d.summary, lang) || t('dash.summary.empty')}</p>
          <Tooltip label={t('dash.summary.hint')}><span><Button size="sm" icon={<IconSparkle size={14} />} loading={busy === 'sum'} onClick={() => { void run('sum', () => actions.dashboardPage.rewriteSummary(d.id)) }}>{t('dash.rewrite')}</Button></span></Tooltip>
        </section>
        {arrange && <p className={css.muted}>{t('dash.arrange.hint')}</p>}
        {d.cards.length === 0 ? (
          <EmptyState icon={<IconChart size={20} />} title={t('dash.empty.cards')} body={t('dash.empty.cardsBody')} primary={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { setAdding(true) }}>{t('dash.add')}</Button>} />
        ) : (
          <>
            {items.length > 0 && <div className={css.statWrap}><StatStrip items={items.slice(0, 4)} />{arrange && <div className={css.statArr}>{stats.map((c) => <span key={c.id} className={css.statChip}>{loc(c.title, lang)}{cardActions(c, d.cards.indexOf(c))}</span>)}</div>}</div>}
            <div className={css.grid}>
              {others.map((c) => (
                <article key={c.id} className={css.card} data-kind={defaultChart(c)}>
                  <header><h3>{loc(c.title, lang)}</h3><span className={css.cardKind}>{t('dash.type.' + (c.kind === 'list' ? 'donut' : defaultChart(c)))}</span>{cardActions(c, d.cards.indexOf(c))}</header>
                  <CardBody c={c} lang={lang} />
                </article>
              ))}
            </div>
          </>
        )}
      </StateGate>
      <AddCard open={adding} onClose={() => { setAdding(false) }} onAdd={async (c) => { try { await saveCards([...d.cards, c]); toast({ title: t('dash.card.added'), tone: 'success' }) } catch (e) { reportError(e); throw e } }} />
      <ShareDialog d={d} open={sharing} onClose={() => { setSharing(false) }} />
      <span hidden>{name}</span>
    </Page>
  )
}

function NewDashboard({ open }: { open: boolean }) {
  const t = useT()
  const [name, setName] = useState('')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const close = (): void => { navigate(ROUTES.dashboards) }
  const submit = async (): Promise<void> => {
    setTouched(true)
    if (!name.trim() || busy) return
    setBusy(true)
    try { const d = await actions.dashboardPage.create(name.trim()); setName(''); setTouched(false); toast({ title: t('dash.created', { name: d.name as string }), tone: 'success' }); navigate(`${ROUTES.dashboards}/${d.id}`) } catch (e) { reportError(e, () => { void submit() }) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onClose={close} title={t('dash.new')} description={t('dash.new.sub')} size="sm" footer={<><Button variant="ghost" onClick={close}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} onClick={() => { void submit() }}>{t('dash.new.create')}</Button></>}>
      <form className={css.form} onSubmit={(e) => { e.preventDefault(); void submit() }} noValidate>
        <Field label={t('dash.new.name')} required error={touched && !name.trim() ? t('dash.new.nameError') : undefined}><TextInput autoFocus value={name} placeholder={t('dash.new.namePh')} onChange={(e) => { setName(e.target.value) }} /></Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

export function Dashboards({ params }: ScreenProps) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const all = useStore((s) => s.c.dashboards)
  const spaceId = useStore((s) => s.currentSpaceId)
  const list = useMemo(() => all.filter((d) => d.spaceId === spaceId && !d.deletedAt), [all, spaceId])
  const isNew = location.hash.includes('/dashboards/new')
  const id = params['id'] && !isNew ? params['id'] : undefined
  void store
  if (id) return <Detail id={id} />
  const newBtn = <Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate(ROUTES.dashboards + '/new') }}>{t('dash.new')}</Button>
  return (
    <Page title={t('dash.title')} subtitle={t('dash.subtitle', { n: list.length })} actions={newBtn}>
      <StateGate isEmpty={list.length === 0} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}
        empty={<EmptyState icon={<IconChart size={20} />} title={t('dash.empty.title')} body={t('dash.empty.body')} primary={newBtn} />}>
        <ul className={css.list}>
          {list.map((d) => (
            <li key={d.id}>
              <button type="button" className={css.listCard} onClick={() => { navigate(`${ROUTES.dashboards}/${d.id}`) }}>
                <span className={css.listTop}><strong>{loc(d.name, lang)}</strong>{d.shared && <span className={css.shared}><IconGlobe size={12} />{t('dash.shared')}</span>}</span>
                <span className={css.listSummary}>{loc(d.summary, lang) || t('dash.summary.empty')}</span>
                <span className={css.listFoot}>{t('dash.cards', { n: d.cards.length })} · {t('dash.updated', { when: relativeTime(d.updatedAt, f.lang) })}</span>
              </button>
            </li>
          ))}
        </ul>
      </StateGate>
      <NewDashboard open={isNew} />
    </Page>
  )
}
