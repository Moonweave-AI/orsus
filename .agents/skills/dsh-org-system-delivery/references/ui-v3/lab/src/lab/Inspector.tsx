/** Inspector drawer: screen meta from the registry + the state simulator. */
import { useState, useSyncExternalStore } from 'react'
import { Button, Segmented, Switch, Select, Tabs, cx } from '../ds/index.ts'
import { getScreen, registryVersion, subscribeRegistry } from '../app/registry.ts'
import { shared, type Latency } from '../shared.ts'
import { actions, store, useStore, type ErrorKind, type ScreenState } from '../store/index.ts'
import { useT } from '../i18n/index.ts'
import { StatusTag } from './IndexPanel.tsx'
import { useLabBus, useSim } from './useLabState.ts'
import css from './Lab.module.css'

const STATES: ScreenState[] = ['normal', 'loading', 'empty', 'error', 'offline', 'forbidden', 'conflict']
const OPTIONAL_METHODS = ['inbox.setLater', 'inbox.reply', 'orgChart.createCircle', 'goalsPage.createObjective', 'goalsPage.addKeyResult', 'chatPage.createChannel', 'space.setArchived']

function List({ items }: { items: string[] }) { return items.length === 0 ? <span className={css.muted}>—</span> : <ul className={css.mono}>{items.map((x) => <li key={x}>{x}</li>)}</ul> }
function Row({ label, children }: { label: string; children: React.ReactNode }) { return <div className={css.metaRow}><dt>{label}</dt><dd>{children}</dd></div> }

function Meta() {
  const t = useT()
  const bus = useLabBus()
  useSyncExternalStore(subscribeRegistry, registryVersion)
  const screen = getScreen(bus.screenId)
  if (!screen) return <p className={css.muted}>{t('lab.noMeta')}</p>
  const m = screen.meta
  return (
    <dl className={css.meta}>
      <Row label={t('lab.route')}><code>{screen.route}</code></Row>
      <Row label={t('lab.status')}><StatusTag status={m.status} />{m.status === 'be-gap' && <span className={css.needs}>{t('lab.needsBackendTag')}</span>}</Row>
      <Row label={t('lab.package')}><code>{m.package}</code></Row>
      <Row label={t('lab.slot')}><code>{m.slot}</code></Row>
      <Row label={t('lab.flowsUsing')}>{m.flows.join(', ') || '—'}</Row>
      <Row label={t('lab.filesChange')}><List items={m.files.change} /></Row>
      <Row label={t('lab.filesAdd')}><List items={m.files.add} /></Row>
      <Row label={t('lab.remotes')}><List items={m.remotes} /></Row>
      <Row label={t('lab.i18nNs')}><code>{m.i18nNs}</code></Row>
      {m.notes && <Row label={t('lab.notes')}>{m.notes}</Row>}
    </dl>
  )
}

function Simulator() {
  const t = useT()
  const bus = useLabBus()
  const sim = useSim()
  const firstRun = useStore((s) => s.account === null && s.currentSpaceId === null)
  const current: ScreenState = sim.screenStates[bus.screenId] ?? 'normal'
  const lat: Latency[] = ['instant', 'fast', 'normal', 'slow']
  return (
    <div className={css.sim}>
      <section>
        <h3 className={css.h3}>{t('lab.state')}</h3>
        <p className={css.muted}>{t('lab.stateHint')}</p>
        <div className={css.stateGrid} role="radiogroup" aria-label={t('lab.state')}>
          {STATES.map((s) => <button key={s} type="button" role="radio" aria-checked={current === s} disabled={!bus.screenId} className={cx(css.stateBtn, current === s && css.stateOn)} onClick={() => { shared.sim.setScreenState(bus.screenId, s) }}>{t(`lab.state.${s}`)}</button>)}
        </div>
      </section>
      <section>
        <h3 className={css.h3}>{t('lab.latency')}</h3>
        <Segmented options={lat.map((l) => ({ value: l, label: t(`lab.latency.${l}`) }))} value={sim.latency} onChange={(v) => { shared.sim.set({ latency: v }) }} label={t('lab.latency')} />
      </section>
      <section className={css.switchRow}><Switch checked={sim.offline} onChange={(v) => { shared.sim.set({ offline: v }) }} label={t('lab.offlineAll')} /></section>
      <section>
        <h3 className={css.h3}>{t('lab.forceNext')}</h3>
        <Select aria-label={t('lab.forceNext')} value={sim.forceNext ?? ''} onChange={(v) => { shared.sim.set({ forceNext: (v || null) as ErrorKind | null }) }} options={[{ value: '', label: t('lab.noneForced') }, ...(['error', 'offline', 'forbidden', 'conflict'] as const).map((k) => ({ value: k, label: t(`lab.state.${k}`) }))]} />
      </section>
      <section>
        <h3 className={css.h3}>{t('lab.missingOpt')}</h3>
        <div className={css.checks}>
          {OPTIONAL_METHODS.map((m) => (
            <label key={m} className={css.check}><input type="checkbox" checked={sim.missing.includes(m)} onChange={(e) => { shared.sim.set({ missing: e.target.checked ? [...sim.missing, m] : sim.missing.filter((x) => x !== m) }) }} /><code>{m}</code></label>
          ))}
        </div>
      </section>
      <section>
        <h3 className={css.h3}>{t('lab.data')}</h3>
        <div className={css.btnRow}>
          <Button size="sm" onClick={() => { actions.dev.resetDemo() }}>{t('lab.resetData')}</Button>
          <Button size="sm" onClick={() => { if (firstRun) store.resetDemo(); else actions.dev.enterFirstRun() }}>{firstRun ? t('lab.exitFirstRun') : t('lab.firstRun')}</Button>
        </div>
      </section>
    </div>
  )
}

export function Inspector() {
  const t = useT()
  const [tab, setTab] = useState<'meta' | 'sim'>('meta')
  return (
    <aside className={css.inspector} aria-label={t('lab.inspector')}>
      <Tabs items={[{ value: 'meta', label: t('lab.inspector') }, { value: 'sim', label: t('lab.simulator') }]} value={tab} onChange={setTab} appearance="underline" label={t('lab.inspector')} />
      <div className={css.inspectorBody}>{tab === 'meta' ? <Meta /> : <Simulator />}</div>
    </aside>
  )
}
