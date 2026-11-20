/** A6 account and usage: profile, balance and quota notices, bonus notice, usage board, sign out with confirmation. */
import { useEffect, useState } from 'react'
import { Avatar, Button, Dialog, EmptyState, IconChart, Notice, ProgressBar, Segmented, SkeletonRows, StatStrip, StatusChip, TextInput, toast } from '../../ds/index.ts'
import { IconExternal } from '../../app/_pending/icons.tsx'
import { useFormat, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { actions, useStore } from '../../store/index.ts'
import { useEntry } from '../../store/domains/entry.ts'
import { Group, Row, Rows, useAutosave } from './frame.tsx'
import './i18n.ts'
import css from './settings.module.css'

type Usage = Awaited<ReturnType<typeof actions.accountFlow.usageReport>>

function UsageBoard() {
  const t = useT()
  const f = useFormat()
  const [range, setRange] = useState<'7' | '30'>('30')
  const [data, setData] = useState<Usage | null>(null)
  const [err, setErr] = useState(false)
  const acc = useStore((s) => s.account)
  const load = (): void => { setErr(false); setData(null); actions.accountFlow.usageReport(range === '7' ? 7 : 30).then(setData).catch(() => { setErr(true) }) }
  useEffect(load, [range, acc?.used])
  return (
    <Group title={t('settings.a.usage')} desc={t('settings.a.usageDesc')} actions={<Segmented label={t('settings.a.usage')} value={range} onChange={setRange} options={[{ value: '7', label: t('settings.a.range7') }, { value: '30', label: t('settings.a.range30') }]} />}>
      <Rows>
        {err && <div className={css.conflict}><Notice tone="danger" title={t('settings.a.usageError')} action={<Button size="sm" onClick={load}>{t('common.retry')}</Button>}>{t('common.errorBody')}</Notice></div>}
        {!err && data === null && <div className={css.conflict}><SkeletonRows rows={4} label={t('common.loading')} /></div>}
        {data && data.days.length === 0 && <EmptyState compact icon={<IconChart size={20} />} title={t('settings.a.usageEmpty')} body={t('settings.a.usageEmptyBody')} />}
        {data && data.days.length > 0 && (() => {
          const max = Math.max(...data.days.map((d) => d.tokens))
          const peak = data.days.reduce((a, d) => (d.tokens > a.tokens ? d : a), data.days[0] as { day: number; tokens: number })
          return (
            <>
              <div className={css.conflict}><StatStrip items={[{ label: t('settings.a.total'), value: f.num(data.total) }, { label: t('settings.a.avg'), value: f.num(Math.round(data.total / data.days.length)) }, { label: t('settings.a.peak'), value: f.num(peak.tokens) }]} /></div>
              <div className={css.bars} role="img" aria-label={t('settings.a.usageDesc')}>{data.days.map((d) => <span key={d.day} className={css.bar} title={`${t('settings.a.day', { n: d.day + 1 })}: ${f.num(d.tokens)}`} style={{ '--h': `${Math.round((d.tokens / max) * 100)}%` } as React.CSSProperties} />)}</div>
              <div className={css.axis}><span>{t('settings.a.day', { n: 1 })}</span><span>{t('settings.a.day', { n: data.days.length })}</span></div>
              {data.models.map((m) => <Row key={m.name} label={m.name}><div className={css.numW}><ProgressBar value={(m.tokens / data.models.reduce((n, x) => n + x.tokens, 0)) * 100} label={m.name} /></div><span className={css.rowDesc}>{f.num(m.tokens)}</span></Row>)}
            </>
          )
        })()}
      </Rows>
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
  useEffect(() => { setName(acc?.name ?? '') }, [acc?.name])
  if (!acc) {
    return <EmptyState title={t('settings.a.signedOut')} body={t('settings.a.signedOutBody')} primary={<Button variant="accent" onClick={() => { navigate('/entry/sign-in') }}>{t('settings.a.signIn')}</Button>} />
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
  return (
    <StateGate isEmpty={false} empty={null} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} skeleton={<SkeletonRows rows={6} avatar label={t('common.loading')} />}>
      <Group title={t('settings.a.profile')} save={save}>
        <Rows>
          <div className={css.profile}>
            <Avatar kind="human" name={acc.name} size={56} />
            <div className={css.profileText}>
              <div className={css.nameInput}><TextInput aria-label={t('settings.a.name')} invalid={nameErr} value={name} onChange={(e) => { setName(e.target.value) }} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit() }} /></div>
              {nameErr && <span className={css.failed}>{t('settings.a.nameError')}</span>}
              <div className={css.profileMeta}><span>{acc.email}</span><span>·</span><span>{acc.handle}</span><StatusChip status="done" label={t('settings.a.plan', { plan: acc.plan })} /><span>{t('settings.a.signedWith', { p: t(`entry.provider.${acc.provider === 'api-key' ? 'password' : acc.provider}`) })}</span></div>
            </div>
          </div>
        </Rows>
      </Group>
      {!acked && <Notice tone="success" title={t('settings.a.bonus')} action={<Button size="sm" onClick={() => { void actions.accountFlow.ackBonusNotified() }}>{t('settings.a.bonusOk')}</Button>}>{t('settings.a.bonusBody')}</Notice>}
      {pct >= 100 ? <Notice tone="danger" title={t('settings.a.quotaOut')} action={<Button size="sm" variant="accent" onClick={() => { setTop(true) }}>{t('settings.a.topUp')}</Button>}>{t('settings.a.quotaBody', { n: acc.resetsInDays })}</Notice>
        : pct >= 80 ? <Notice tone="warn" title={t('settings.a.quota', { pct })} action={<Button size="sm" onClick={() => { setTop(true) }}>{t('settings.a.topUp')}</Button>}>{t('settings.a.quotaBody', { n: acc.resetsInDays })}</Notice> : null}
      <Group title={t('settings.a.balance')} desc={t('settings.a.balanceDesc')} actions={<Button size="sm" variant="accent" onClick={() => { setTop(true) }}>{t('settings.a.topUp')}</Button>}>
        <Rows>
          <div className={css.conflict}><StatStrip items={[{ label: t('settings.a.credit'), value: f.money(acc.credit) }, { label: t('settings.a.tokens'), value: f.num(acc.used), unit: `/ ${f.num(acc.limit)}` }, { label: t('settings.a.resets', { n: acc.resetsInDays }), value: `${acc.resetsInDays}`, unit: t('common.today') === '今天' ? '天' : 'd' }]} /></div>
          <div className={css.conflict}><ProgressBar value={pct} tone={pct >= 100 ? 'danger' : pct >= 80 ? 'warn' : 'accent'} label={t('settings.a.tokens')} /></div>
        </Rows>
      </Group>
      <UsageBoard />
      <Group title={t('settings.a.session')}>
        <Rows><Row label={t('settings.a.signOut')} desc={t('settings.a.signOutDesc')}><Button variant="danger" onClick={() => { setOut(true) }}>{t('settings.a.signOut')}</Button></Row></Rows>
      </Group>
      <Dialog open={out} onClose={() => { setOut(false) }} title={t('settings.a.signOutTitle')} description={t('settings.a.signOutBody')} size="sm"
        footer={<><Button variant="ghost" onClick={() => { setOut(false) }}>{t('common.cancel')}</Button><Button variant="danger" loading={busy} onClick={() => { void signOut() }}>{t('settings.a.signOutConfirm')}</Button></>} />
      <Dialog open={top} onClose={() => { setTop(false) }} title={t('settings.a.topUpTitle')} description={t('settings.a.topUpBody')} size="sm"
        footer={<><Button variant="ghost" onClick={() => { setTop(false) }}>{t('common.cancel')}</Button><Button variant="accent" icon={<IconExternal size={14} />} onClick={() => { setTop(false) }}>{t('settings.a.openPlatform')}</Button></>} />
    </StateGate>
  )
}
