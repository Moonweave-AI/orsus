/** Screen and flow index, grouped by FLOWS.md areas, with live status tags. */
import { useMemo, useState, useSyncExternalStore } from 'react'
import { cx, TextInput, IconSearch } from '../ds/index.ts'
import { getScreens, registryVersion, subscribeRegistry, type ScreenArea, type ScreenDef } from '../app/registry.ts'
import { getFlows } from '../app/flows.ts'
import { loc, useLang, useT } from '../i18n/index.ts'
import { shared } from '../shared.ts'
import { startFlow } from './flowPlayer.ts'
import { useLabBus } from './useLabState.ts'
import css from './Lab.module.css'

const AREAS: ScreenArea[] = ['personal', 'entry', 'space', 'work', 'collab', 'org', 'automation', 'insight', 'system', 'foundation']
const FLOW_AREA: Record<string, ScreenArea> = { A: 'entry', B: 'space', C: 'work', D: 'collab', E: 'org', F: 'automation', G: 'insight', H: 'system' }

export function StatusTag({ status }: { status: ScreenDef['meta']['status'] }) {
  const t = useT()
  return <span className={css.tag} data-status={status}>{t(`lab.status.${status}`)}</span>
}

export function IndexPanel() {
  const t = useT()
  const lang = useLang()
  const bus = useLabBus()
  const [q, setQ] = useState('')
  useSyncExternalStore(subscribeRegistry, registryVersion)
  const screens = getScreens().filter((s) => !s.hidden)
  const flows = getFlows()
  const query = q.trim().toLowerCase()
  const groups = useMemo(() => AREAS.map((a) => ({ area: a, items: screens.filter((s) => s.area === a && (!query || t(s.title).toLowerCase().includes(query) || s.meta.flows.join(' ').toLowerCase().includes(query) || s.route.includes(query))) })).filter((g) => g.items.length > 0), [screens, query, lang, t])
  const flowGroups = useMemo(() => {
    const m = new Map<string, typeof flows>()
    for (const f of flows) { if (query && !(f.id.toLowerCase().includes(query) || loc(f.title, lang).toLowerCase().includes(query))) continue; const k = FLOW_AREA[f.id[0] ?? ''] ?? 'system'; m.set(k, [...(m.get(k) ?? []), f]) }
    return [...m.entries()]
  }, [flows, query, lang])
  const open = (s: ScreenDef): void => { if (s.route.includes(':') && !s.sampleRoute) return; shared.lab.go(s.sampleRoute ?? s.route) }
  return (
    <aside className={css.index} aria-label={t('lab.screens')}>
      <div className={css.indexSearch}><TextInput icon={<IconSearch size={14} />} value={q} onChange={(e) => { setQ(e.target.value) }} placeholder={t('lab.searchScreens')} aria-label={t('lab.searchScreens')} /></div>
      <div className={css.indexScroll}>
        {flowGroups.length > 0 && <h2 className={css.h2}>{t('lab.flows')} <span>{t('lab.flowCount', { n: flows.length })}</span></h2>}
        {flowGroups.map(([area, list]) => (
          <section key={'f' + area}>
            <h3 className={css.h3}>{t(`lab.area.${area}`)}</h3>
            {list.map((f) => (
              <button key={f.id} type="button" className={cx(css.row, bus.flowId === f.id && css.rowOn)} onClick={() => { void startFlow(f.id) }}>
                <span className={css.flowId}>{f.id}</span><span className={css.rowTitle}>{loc(f.title, lang)}</span><span className={css.rowMeta}>{f.steps.length}</span>
              </button>
            ))}
          </section>
        ))}
        <h2 className={css.h2}>{t('lab.screens')} <span>{t('lab.screenCount', { n: screens.length })}</span></h2>
        {groups.length === 0 && <p className={css.muted}>{t('lab.noScreens')}</p>}
        {groups.map((g) => (
          <section key={g.area}>
            <h3 className={css.h3}>{t(`lab.area.${g.area}`)}</h3>
            {g.items.map((s) => (
              <button key={s.id} type="button" className={cx(css.row, bus.screenId === s.id && css.rowOn)} onClick={() => { open(s) }} disabled={s.route.includes(':') && !s.sampleRoute}>
                <span className={css.rowTitle}>{t(s.title)}</span>
                <span className={css.rowFlows}>{s.meta.flows.join(' ')}</span>
                <StatusTag status={s.meta.status} />
              </button>
            ))}
          </section>
        ))}
      </div>
    </aside>
  )
}
