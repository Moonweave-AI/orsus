/** H5 desktop chrome: update available, mandatory update (full window), quit confirmation, offline indicator. */
import { useState, useSyncExternalStore } from 'react'
import { Button, Card, Checkbox, Dialog, Notice, ProgressBar, StatusChip } from '../../ds/index.ts'
import { IconWifiOff } from '../../app/_pending/icons.tsx'
import { shared } from '../../shared.ts'
import { useLoc, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { navigate } from '../../app/router.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { actions } from '../../store/index.ts'
import { useEntry } from '../../store/domains/entry.ts'
import './chrome-i18n.ts'
import css from './settings.module.css'

function Notes() {
  const loc = useLoc()
  const u = useEntry((s) => s.update)
  return <ul className={css.notes}>{u.notes.map((n, i) => <li key={i}>{loc(n)}</li>)}</ul>
}

function UpdateDialog() {
  const t = useT()
  const u = useEntry((s) => s.update)
  const [err, setErr] = useState(false)
  const close = (): void => { navigate('/settings/general') }
  const go = (): void => { setErr(false); actions.desktop.downloadUpdate().catch(() => { setErr(true); actions.desktop.setUpdate({ state: 'available' }) }) }
  const state = u.state === 'idle' || u.state === 'checking' ? 'available' : u.state
  return (
    <Dialog open onClose={close} title={state === 'ready' ? t('chrome.u.ready') : t('chrome.u.title', { v: u.version })} description={state === 'ready' ? t('chrome.u.readyBody') : t('chrome.u.body')} size="md"
      footer={state === 'ready'
        ? <><Button variant="ghost" onClick={close}>{t('chrome.u.restartLater')}</Button><Button variant="accent" onClick={() => { actions.desktop.setUpdate({ state: 'idle' }); navigate('/entry/welcome') }}>{t('chrome.u.restart')}</Button></>
        : <><Button variant="ghost" onClick={close} disabled={state === 'downloading'}>{t('chrome.u.later')}</Button><Button variant="accent" loading={state === 'downloading'} onClick={go}>{state === 'downloading' ? t('chrome.u.downloading', { pct: u.pct }) : t('chrome.u.download')}</Button></>}>
      <div className={css.stackGap}>
      {err && <Notice tone="danger" title={t('chrome.u.failed')}>{t('chrome.u.failedBody')}</Notice>}
      {state === 'downloading' && <ProgressBar value={u.pct} label={t('chrome.u.downloading', { pct: u.pct })} />}
      {state !== 'ready' && <><b>{t('chrome.u.notes')}</b><Notes /></>}
      </div>
    </Dialog>
  )
}

function Mandatory() {
  const t = useT()
  const u = useEntry((s) => s.update)
  const [pct, setPct] = useState(0)
  const run = (): void => {
    setPct(4)
    const i = setInterval(() => { setPct((p) => { if (p >= 100) { clearInterval(i); return 100 } return Math.min(100, p + 14) }) }, 450)
  }
  return (
    <div className={css.fullBlock}>
      <div className={css.fullCard}>
        <StatusChip status="needs-you" label={t('chrome.title.mandatory')} />
        <h1>{t('chrome.m.title')}</h1>
        <p>{t('chrome.m.body', { v: u.version })}</p>
        <Notes />
        {pct > 0 && <ProgressBar value={pct} label={t('chrome.m.progress', { pct })} />}
        {pct >= 100 && <p role="status">{t('chrome.m.done')}</p>}
        <div className={css.row}><Button variant="ghost" onClick={() => { navigate('/entry/welcome') }}>{t('chrome.m.quit')}</Button><Button variant="accent" loading={pct > 0 && pct < 100} onClick={run}>{pct > 0 && pct < 100 ? t('chrome.m.progress', { pct }) : t('chrome.m.install')}</Button></div>
      </div>
    </div>
  )
}

function QuitDialog() {
  const t = useT()
  const [open, setOpen] = useState(true)
  const [remember, setRemember] = useState(false)
  const [tray, setTray] = useState(false)
  return (
    <>
      <Notice tone={tray ? 'success' : 'info'}>{tray ? t('chrome.q.hidden') : <Button onClick={() => { setOpen(true) }}>{t('chrome.q.open')}</Button>}</Notice>
      <Dialog open={open} onClose={() => { setOpen(false) }} title={t('chrome.q.title')} description={t('chrome.q.body')} size="sm"
        footer={<><Button variant="ghost" onClick={() => { setOpen(false) }}>{t('chrome.q.cancel')}</Button><Button onClick={() => { setTray(true); setOpen(false) }}>{t('chrome.q.tray')}</Button><Button variant="danger" onClick={() => { setOpen(false); navigate('/entry/welcome') }}>{t('chrome.q.quit')}</Button></>}>
        <div className={css.stackGap}>
        <Notice tone="info">{t('chrome.q.draft')}</Notice>
        <Checkbox checked={remember} onChange={setRemember} label={t('chrome.q.remember')} />
        </div>
      </Dialog>
    </>
  )
}

function Offline() {
  const t = useT()
  const offline = useSyncExternalStore(shared.sim.subscribe, () => shared.sim.state.offline)
  const [recon, setRecon] = useState(false)
  const back = (): void => { setRecon(true); setTimeout(() => { setRecon(false); shared.sim.set({ offline: false }) }, 1400) }
  const label = offline ? (recon ? t('chrome.o.reconnecting') : t('chrome.o.offline')) : t('chrome.o.online')
  return (
    <Card>
      <div className={css.row}>
        <span className={css.conn} role="status" aria-label={t('chrome.o.pill')}><IconWifiOff size={14} />{label}</span>
        {offline ? <Button variant="accent" loading={recon} onClick={back}>{t('chrome.o.goOnline')}</Button> : <Button onClick={() => { shared.sim.set({ offline: true }) }}>{t('chrome.o.goOffline')}</Button>}
      </div>
      <p className={css.rowDesc}>{t('chrome.o.body')}</p>
    </Card>
  )
}

/** Static `/system/chrome/mandatory` route: the router gives it no `:mode` param. */
export function MandatoryChromeScreen() { return <Mandatory /> }

export function DesktopChromeScreen({ params }: ScreenProps) {
  const t = useT()
  const mode = params['mode'] ?? (/\/system\/chrome\/([a-z]+)/.exec(location.hash)?.[1] ?? 'update')
  if (mode === 'mandatory') return <Mandatory />
  return (
    <Page title={t('chrome.pageTitle')} subtitle={t('chrome.pageSub')} width="content">
      <div className={css.mock} aria-hidden="true"><div /><div /><div /></div>
      {mode === 'update' && <UpdateDialog />}
      {mode === 'quit' && <QuitDialog />}
      {mode === 'offline' && <Offline />}
    </Page>
  )
}
