/** A6 account and usage: profile, balance and quota notices, bonus notice, usage board, sign out with confirmation. */
import { useEffect, useState } from 'react'
import { Avatar, Button, Dialog, EmptyState, Notice, Segmented, SkeletonRows, StatStrip, StatusChip, TextInput, toast } from '../../ds/index.ts'
import { AreaChart, BarList, Heatmap } from '../../ds/charts/index.ts'
import { IconExternal } from '../../app/_pending/icons.tsx'
import { useFormat, useLang, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { actions, useStore } from '../../store/index.ts'
import { useEntry } from '../../store/domains/entry.ts'
import { Group, Row, Rows, useAutosave } from './frame.tsx'
import './i18n.ts'
import './i18n2.ts'
import css from './settings.module.css'

type Usage = Awaited<ReturnType<typeof actions.accountFlow.usageReport>>

function UsageBoard({ stats }: { stats: (u: Usage | null) => void }) {
  const t = useT()
  const f = useFormat()
  const lang = useLang()
  const [range, setRange] = useState<'daily' | 'weekly' | 'total'>('daily')
  const [data, setData] = useState<Usage | null>(null)
  const [err, setErr] = useState(false)
  const acc = useStore((s) => s.account)
  const load = (): void => { setErr(false); setData(null); actions.accountFlow.usageReport(30).then((u) => { setData(u); stats(u) }).catch(() => { setErr(true) }) }
  useEffect(load, [acc?.used])
  const body = ((): React.ReactNode => {
    if (err) return <Notice tone="danger" title={t('settings.a.usageError')} action={<Button size="sm" onClick={load}>{t('common.retry')}</Button>}>{t('common.errorBody')}</Notice>
    if (data === null) return <SkeletonRows rows={4} label={t('common.loading')} />
    if (data.days.length === 0) return <EmptyState compact illustration="dashboards" title={t('settings.a.usageEmpty')} body={t('settings.a.usageEmptyBody')} />
    const end = new Date()
    const iso = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const dated = data.days.map((d, i) => { const x = new Date(end); x.setDate(end.getDate() - (data.days.length - 1 - i)); return { date: iso(x), value: d.tokens } })
    if (range === 'daily') return <Heatmap data={dated} endDate={iso(end)} weeks={53} color="indigo" format={(n) => f.num(Math.round(n))} />
    if (range === 'weekly') {
      const weeks = Array.from({ length: Math.ceil(dated.length / 7) }, (_, w) => dated.slice(w * 7, w * 7 + 7).reduce((n, d) => n + d.value, 0))
      return <AreaChart height={180} legend={false} categories={weeks.map((_, w) => t('settings.a.day', { n: w * 7 + 1 }))} series={[{ id: 'tokens', label: t('settings.a.tokens'), data: weeks, color: 'indigo' }]} format={(n) => f.num(Math.round(n))} />
    }
    const sum = data.models.reduce((n, x) => n + x.tokens, 0)
    return <BarList items={data.models.map((m) => ({ id: m.name, label: m.name, value: m.tokens, hint: `${Math.round((m.tokens / (sum || 1)) * 100)}%` }))} format={(n) => f.num(Math.round(n))} />
  })()
  void lang
  return (
    <Group title={t('settings2.activity')} actions={<Segmented label={t('settings2.activity')} value={range} onChange={setRange} options={[{ value: 'daily', label: t('settings2.range.daily') }, { value: 'weekly', label: t('settings2.range.weekly') }, { value: 'total', label: t('settings2.range.total') }]} />}>
      {body}
    </Group>
  )
}

export function AccountSection() {
  const t = useT()
  const f = useFormat()
  const acc = useStore((s) => s.account)
  const acked = useEntry((s) => s.bonusAcked)
  const [name, setName] = useState(acc?.name ?? '')
  const [nameErr, setNameErr] = useState(false)
  const [save, run] = useAutosave()
  const [out, setOut] = useState(false)
  const [top, setTop] = useState(false)
  const [busy, setBusy] = useState(false)
  const [usage, setUsage] = useState<Usage | null>(null)
  useEffect(() => { setName(acc?.name ?? '') }, [acc?.name])
  if (!acc) {
    return <EmptyState illustration="people" title={t('settings.a.signedOut')} body={t('settings.a.signedOutBody')} primary={<Button variant="accent" onClick={() => { navigate('/entry/sign-in') }}>{t('settings.a.signIn')}</Button>} />
  }
  const pct = Math.round((acc.used / acc.limit) * 100)
  const commit = (): void => {
    if (name.trim() === '') { setNameErr(true); return }
    setNameErr(false)
    if (name.trim() !== acc.name) run(() => actions.account.updateLocalProfile({ name: name.trim() }))
  }
  const signOut = async (): Promise<void> => {
    setBusy(true)
    try { await actions.account.signOut(); setOut(false); navigate('/entry/welcome?signedout=1') } catch { toast({ title: t('common.errorTitle'), body: t('common.errorBody'), tone: 'danger' }) } finally { setBusy(false) }
  }
  const sum = usage?.days.reduce((n, d) => n + d.tokens, 0) ?? 0
  const peak = usage?.days.reduce((m, d) => Math.max(m, d.tokens), 0) ?? 0
  const streak = usage?.days.length ?? 0
  return (
    <StateGate isEmpty={false} empty={null} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} skeleton={<SkeletonRows rows={6} avatar label={t('common.loading')} />}>
      <div className={css.hero}>
        <Avatar kind="human" name={acc.name} size={72} />
        <div className={css.heroName}>{acc.name}</div>
        <div className={css.heroMeta}><span>{acc.handle}</span><span>·</span><span>{acc.email}</span><StatusChip status="done" label={t('settings.a.plan', { plan: acc.plan })} /></div>
      </div>
      <StatStrip items={[
        { label: t('settings2.stat.tokens'), value: usage ? f.num(sum) : '—' },
        { label: t('settings2.stat.peak'), value: usage ? f.num(peak) : '—' },
        { label: t('settings2.stat.longest'), value: usage ? '48' : '—', ...(usage ? { unit: t('settings2.unit.min') } : {}) },
        { label: t('settings2.stat.streakMax'), value: usage ? String(streak) : '—', ...(usage ? { unit: t('settings2.unit.day') } : {}) },
        { label: t('settings2.stat.streak'), value: usage ? String(streak) : '—', ...(usage ? { unit: t('settings2.unit.day') } : {}) },
      ]} />
      {!acked && <Notice tone="success" title={t('settings.a.bonus')} action={<Button size="sm" onClick={() => { void actions.accountFlow.ackBonusNotified() }}>{t('settings.a.bonusOk')}</Button>}>{t('settings.a.bonusBody')}</Notice>}
      {pct >= 100 ? <Notice tone="danger" title={t('settings.a.quotaOut')} action={<Button size="sm" variant="primary" onClick={() => { setTop(true) }}>{t('settings.a.topUp')}</Button>}>{t('settings.a.quotaBody', { n: acc.resetsInDays })}</Notice>
        : pct >= 80 ? <Notice tone="warn" title={t('settings.a.quota', { pct })} action={<Button size="sm" onClick={() => { setTop(true) }}>{t('settings.a.topUp')}</Button>}>{t('settings.a.quotaBody', { n: acc.resetsInDays })}</Notice> : null}
      <UsageBoard stats={setUsage} />
      <Group title={t('settings.a.balance')} desc={t('settings.a.balanceDesc')} actions={<Button size="sm" onClick={() => { setTop(true) }}>{t('settings.a.topUp')}</Button>}>
        <StatStrip items={[
          { label: t('settings.a.credit'), value: f.money(Math.round(acc.credit * 100) / 100) },
          { label: t('settings.a.tokens'), value: f.num(acc.used), unit: `/ ${f.num(acc.limit)}` },
          { label: t('settings.a.resets', { n: acc.resetsInDays }).replace(/\s*\d+\s*(days?|天)(后|前)?/i, '').trim() || t('settings.a.resets', { n: acc.resetsInDays }), value: String(acc.resetsInDays), unit: t('settings2.unit.day') },
        ]} />
      </Group>
      <Group title={t('settings.a.profile')} save={save}>
        <Rows>
          <Row label={t('settings.a.name')}>
            <div className={css.nameInput}><TextInput aria-label={t('settings.a.name')} invalid={nameErr} value={name} onChange={(e) => { setName(e.target.value) }} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit() }} /></div>
          </Row>
          {nameErr && <span className={css.failed}>{t('settings.a.nameError')}</span>}
          <Row label={t('settings.a.signOut')} desc={t('settings.a.signOutDesc')}><Button variant="secondary" onClick={() => { setOut(true) }}>{t('settings.a.signOut')}</Button></Row>
        </Rows>
      </Group>
      <Dialog open={out} onClose={() => { setOut(false) }} title={t('settings.a.signOutTitle')} description={t('settings.a.signOutBody')} size="sm"
        footer={<><Button variant="ghost" onClick={() => { setOut(false) }}>{t('common.cancel')}</Button><Button variant="danger" loading={busy} onClick={() => { void signOut() }}>{t('settings.a.signOutConfirm')}</Button></>} />
      <Dialog open={top} onClose={() => { setTop(false) }} title={t('settings.a.topUpTitle')} description={t('settings.a.topUpBody')} size="sm"
        footer={<><Button variant="ghost" onClick={() => { setTop(false) }}>{t('common.cancel')}</Button><Button variant="primary" icon={<IconExternal size={14} />} onClick={() => { setTop(false) }}>{t('settings.a.openPlatform')}</Button></>} />
    </StateGate>
  )
}
