/** H2 plugins: market browse/search, installed list, detail sheet (enable, configure, remove with undo), install dialog. */
import { useEffect, useMemo, useState } from 'react'
import { Button, Card, Checkbox, Dialog, EmptyState, Field, FilterBar, IconCheck, IconPuzzle, IconStar, IconTrash, Illustration, Notice, ProgressBar, Segmented, Select, Sheet, Skeleton, StatusChip, Switch, Tabs, TextInput, toast, confirm, type FilterChip } from '../../ds/index.ts'
import { useFormat, useLoc, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { actions, store, useStore, type Plugin } from '../../store/index.ts'
import { PLUGIN_META, ensureCatalog, entry, errorCode, useEntry, type ConfigValue, type InstallSource, type PluginMeta } from '../../store/domains/entry.ts'
import { ErrorNotice, PasswordInput } from '../entry/parts.tsx'
import '../entry/i18n.ts'
import './i18n.ts'
import css from './plugins.module.css'

const metaOf = (id: string): PluginMeta | undefined => PLUGIN_META[id]
const isInstalled = (p: Plugin): boolean => p.kind === 'installed'
const SOURCES: InstallSource[] = ['package', 'git', 'tarball', 'path']
const CAT_HUE: Record<string, string> = { integrations: 'sky', data: 'emerald', productivity: 'amber', dev: 'violet' }
/** Demo rating in 4.2 to 4.9, stable per plugin id (the Host has no rating field yet). */
const ratingOf = (id: string): string => (4.2 + ([...id].reduce((n, c) => n + c.charCodeAt(0), 0) % 8) / 10).toFixed(1)
const CATS = ['all', 'integrations', 'data', 'productivity', 'dev'] as const

function PermLine({ perm }: { perm: string }) {
  const t = useT()
  const [kind, ...rest] = perm.split(':')
  const x = rest.join(':')
  const key = kind === 'network' || kind === 'read' || kind === 'write' || kind === 'device' ? `plug.perm.${kind}` : null
  return <li>{key ? t(key, { x }) : <code>{perm}</code>}</li>
}

function Detail({ id }: { id: string }) {
  const t = useT()
  const loc = useLoc()
  const f = useFormat()
  const p = useStore((s) => s.c.plugins.find((x) => x.id === id))
  const cfg = useEntry((s) => s.pluginConfig[id])
  const [saved, setSaved] = useState(false)
  const close = (): void => { navigate('/plugins') }
  const meta = metaOf(id)
  const set = (key: string, v: ConfigValue): void => { actions.pluginConfig.update(id, { [key]: v }).then(() => { setSaved(true); setTimeout(() => { setSaved(false) }, 1400) }).catch(() => { toast({ title: t('settings.saveFailed'), tone: 'danger' }) }) }
  const toggle = (on: boolean): void => { if (p) actions.pluginManager.setBundleEnabled(p.id, on).catch(() => { toast({ title: t('plug.detail.enableFailed', { name: p.name }), tone: 'danger' }) }) }
  const remove = async (): Promise<void> => {
    if (!p) return
    const ok = await confirm({ title: t('plug.detail.remove') + ' ' + p.name, body: t('plug.detail.removeBody'), confirmLabel: t('plug.detail.remove'), tone: 'danger' })
    if (!ok) return
    try {
      const was = await actions.pluginConfig.uninstall(p.id)
      toast({ title: t('plug.detail.removed', { name: p.name }), tone: 'success', durationMs: 8000, action: { label: t('common.undo'), onClick: () => { void actions.pluginConfig.reinstall(p.id, was?.enabled ?? true).then(() => { toast({ title: t('plug.detail.restored', { name: p.name }), tone: 'info' }) }) } } })
      close()
    } catch { toast({ title: t('common.errorTitle'), tone: 'danger' }) }
  }
  return (
    <Sheet open onClose={close} title={p?.name ?? t('plug.title.detail')} width={480}
      footer={p && isInstalled(p) ? <><Button variant="danger-soft" icon={<IconTrash size={14} />} onClick={() => { void remove() }}>{t('plug.detail.remove')}</Button><Button onClick={close}>{t('common.close')}</Button></> : <Button onClick={close}>{t('common.close')}</Button>}>
      {!p ? <EmptyState title={t('plug.detail.notFound')} body={t('plug.detail.notFoundBody')} primary={<Button onClick={close}>{t('plug.detail.back')}</Button>} /> : (
        <div className={css.body}>
          <div className={css.detailHead}><span className={css.tile}>{p.name.charAt(0)}</span><div><h3>{p.name}</h3><div className={css.sub}>{t('plug.by', { a: p.author })} · {t('plug.v', { v: p.version })}</div></div></div>
          {isInstalled(p) && <Switch label={p.enabled ? t('plug.enabled') : t('plug.disabled')} checked={p.enabled} onChange={toggle} />}
          {!isInstalled(p) && <Button variant="accent" onClick={() => { void actions.pluginManager.install(p.id).catch(() => { toast({ title: t('common.errorTitle'), tone: 'danger' }) }) }}>{t('plug.installBtn')}</Button>}
          <section className={css.section}><h4>{t('plug.detail.about')}</h4><p>{meta ? loc(meta.readme) : loc(p.desc)}</p></section>
          <section className={css.section}><h4>{t('plug.detail.permissions')}</h4><ul className={css.perms}>{(meta?.permissions ?? ['read:workspace']).map((x) => <PermLine key={x} perm={x} />)}</ul></section>
          <section className={css.section}>
            <div className={css.row}><h4>{t('plug.detail.configure')}</h4>{saved && <span className={css.sub}><IconCheck size={12} /> {t('plug.detail.saved')}</span>}</div>
            {!isInstalled(p) ? <p>{t('plug.detail.configureNeedsInstall')}</p> : !meta || meta.config.length === 0 ? <p>{t('plug.detail.configureEmpty')}</p> : (
              <div className={css.field}>
                {meta.config.map((c) => {
                  const v = cfg?.[c.key] ?? c.def
                  return (
                    <Field key={c.key} label={loc(c.label)} {...(c.help ? { help: loc(c.help) } : {})}>
                      {c.type === 'switch' ? <Switch hideLabel label={loc(c.label)} checked={v === true} onChange={(x) => { set(c.key, x) }} />
                        : c.type === 'secret' ? <PasswordInput value={String(v)} autoComplete="off" onChange={(x) => { set(c.key, x) }} />
                        : c.type === 'select' ? <Select value={String(v)} onChange={(x) => { set(c.key, x) }} options={(c.options ?? []).map((o) => ({ value: o, label: o }))} />
                        : <TextInput value={String(v)} onChange={(e) => { set(c.key, e.target.value) }} />}
                    </Field>
                  )
                })}
              </div>
            )}
          </section>
          <section className={css.section}><h4>{t('plug.detail.info')}</h4><dl className={css.meta}><dt>{t('plug.detail.version')}</dt><dd>{p.version}</dd><dt>{t('plug.detail.author')}</dt><dd>{p.author}</dd>{meta && <><dt>{t('plug.detail.category')}</dt><dd>{t(`plug.cat.${meta.category}`)}</dd><dt>{t('plug.detail.updated')}</dt><dd>{f.date(meta.updated)}</dd></>}</dl></section>
        </div>
      )}
    </Sheet>
  )
}

function InstallDialog() {
  const t = useT()
  const inst = useEntry((s) => s.install)
  const [source, setSource] = useState<InstallSource>('package')
  const [spec, setSpec] = useState('')
  const [touched, setTouched] = useState(false)
  const [err, setErr] = useState<unknown>(null)
  const [trust, setTrust] = useState(false)
  const [mirror, setMirror] = useState<{ label: string; ms: number } | null>(null)
  const close = (): void => { actions.pluginInstall.cancel(); navigate('/plugins') }
  useEffect(() => { actions.pluginInstall.cancel(); actions.pluginMarket.fastestMirror().then(setMirror).catch(() => { setMirror(null) }) }, [])
  const resolve = async (): Promise<void> => {
    setTouched(true); setErr(null)
    try { await actions.pluginInstall.resolve(source, spec) } catch (e) { setErr(e) }
  }
  const phase = inst.phase
  const plan = inst.plan
  const steps = ['resolve', 'download', 'verify', 'build', 'activate'] as const
  const title = phase === 'approval' && plan ? t('plug.i.approveTitle', { name: plan.name }) : phase === 'installing' && plan ? t('plug.i.progressTitle', { name: plan.name }) : phase === 'done' && plan ? t('plug.i.doneTitle', { name: plan.name }) : phase === 'failed' ? t('plug.i.failedTitle') : t('plug.i.title')
  const footer = phase === 'approval' ? <><Button variant="ghost" onClick={() => { actions.pluginInstall.cancel() }}>{t('plug.i.back')}</Button><Button variant="accent" disabled={!plan?.signed && !trust} onClick={() => { void actions.pluginInstall.approve() }}>{t('plug.i.approve')}</Button></>
    : phase === 'installing' ? null
    : phase === 'done' ? <><Button variant="ghost" onClick={close}>{t('plug.i.close')}</Button><Button variant="accent" onClick={() => { actions.pluginInstall.cancel(); const id = 'pl-' + (plan?.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-'); navigate(`/plugins/${id}`) }}>{t('plug.i.openPlugin')}</Button></>
    : phase === 'failed' ? <><Button variant="ghost" onClick={close}>{t('plug.i.close')}</Button><Button variant="primary" onClick={() => { void actions.pluginInstall.approve() }}>{t('plug.i.retry')}</Button></>
    : <><Button variant="ghost" onClick={close}>{t('plug.i.cancel')}</Button><Button variant="primary" loading={phase === 'resolving'} onClick={() => { void resolve() }}>{phase === 'resolving' ? t('plug.i.resolving') : t('plug.i.resolve')}</Button></>
  return (
    <Dialog open onClose={close} title={title} size="md" footer={footer}>
      <div className={css.dialogBody}>
        {(phase === 'idle' || phase === 'resolving') && (
          <form onSubmit={(e) => { e.preventDefault(); void resolve() }} className={css.dialogBody} noValidate>
            <Segmented label={t('plug.i.sourceLabel')} value={source} onChange={(v) => { setSource(v); setErr(null) }} options={SOURCES.map((s) => ({ value: s, label: t(`plug.i.${s}`) }))} />
            <Field label={t('plug.i.specLabel')} required help={t(source === 'package' && !mirror ? 'plug.i.help.package0' : `plug.i.help.${source}`, { m: mirror?.label ?? '', ms: mirror?.ms ?? 0 })} error={touched && spec.trim() === '' ? t('plug.i.specError') : undefined}>
              <TextInput autoFocus value={spec} placeholder={t(`plug.i.ph.${source}`)} onChange={(e) => { setSpec(e.target.value) }} />
            </Field>
            <ErrorNotice err={err} ns="plug.i.err" titleKey="plug.i.failedTitle" onRetry={errorCode(err) === 'offline' ? () => { void resolve() } : undefined} />
            <button type="submit" hidden />
          </form>
        )}
        {phase === 'approval' && plan && (
          <>
            <p className={css.sub}>{t('plug.i.approveBody', { name: plan.name, v: plan.version, pub: plan.publisher })}</p>
            <ul className={css.perms}>{plan.permissions.map((x) => <PermLine key={x} perm={x} />)}</ul>
            {plan.signed ? <StatusChip status="done" label={t('plug.i.signed')} /> : <Notice tone="warn">{t('plug.i.unsigned')}</Notice>}
            {!plan.signed && <Checkbox checked={trust} onChange={setTrust} label={t('plug.i.trust')} />}
          </>
        )}
        {(phase === 'installing' || phase === 'failed') && (
          <>
            <ProgressBar value={inst.pct} tone={phase === 'failed' ? 'danger' : 'accent'} label={t('plug.i.progressTitle', { name: plan?.name ?? '' })} />
            <ul className={css.steps}>{steps.map((s) => <li key={s} data-done={inst.log.includes(s) || undefined}><span className={css.tick}><IconCheck size={11} /></span>{t(`plug.i.step.${s}`)}</li>)}</ul>
            {phase === 'failed' && <Notice tone="danger" title={t('plug.i.failedTitle')}>{t('plug.i.failedBody')}</Notice>}
          </>
        )}
        {phase === 'done' && <Notice tone="success">{t('plug.i.doneBody')}</Notice>}
      </div>
    </Dialog>
  )
}

export function PluginsScreen({ params, query }: ScreenProps) {
  const t = useT()
  const loc = useLoc()
  const f = useFormat()
  const plugins = useStore((s) => s.c.plugins)
  const [q, setQ] = useState('')
  const tab = query.get('tab') === 'installed' ? 'installed' : 'discover'
  const cat = (query.get('cat') ?? 'all') as (typeof CATS)[number]
  const id = params['id']
  const installing = location.hash.includes('/plugins/install')
  useEffect(() => { ensureCatalog() }, [])
  const rows = useMemo(() => plugins.filter((p) => p.kind !== 'builtin' && !p.deletedAt), [plugins])
  const installed = rows.filter(isInstalled)
  const list = (tab === 'installed' ? installed : rows).filter((p) => {
    const m = metaOf(p.id)
    const s = q.trim().toLowerCase()
    return (cat === 'all' || m?.category === cat) && (!s || p.name.toLowerCase().includes(s) || loc(p.desc).toLowerCase().includes(s))
  })
  const canSearch = store.hasMethod('pluginMarket.search')
  const chips: FilterChip[] = CATS.map((c) => ({ id: c, label: t(`plug.cat.${c}`), ...(c === 'all' ? {} : { count: rows.filter((p) => metaOf(p.id)?.category === c).length }) }))
  const toggle = (p: Plugin, on: boolean): void => { actions.pluginManager.setBundleEnabled(p.id, on).catch(() => { toast({ title: t('plug.detail.enableFailed', { name: p.name }), tone: 'danger' }) }) }
  const filtering = q !== '' || cat !== 'all'
  void entry
  return (
    <Page title={t('plug.title')} subtitle={t('plug.subtitle')} actions={<Button variant="accent" icon={<IconPuzzle size={14} />} onClick={() => { navigate('/plugins/install') }}>{t('plug.install')}</Button>}
      tabs={<Tabs appearance="underline" value={tab} onChange={(v) => { setQuery('tab', v === 'discover' ? null : v, { replace: true }) }} label={t('plug.title')} items={[{ value: 'discover', label: t('plug.tab.discover') }, { value: 'installed', label: t('plug.tab.installed'), count: installed.length }]} />}>
      {!filtering && tab === 'discover' && <Card className={css.hero ?? ''} padded={false}><div className={css.heroText}><h2>{t('plug.hero.title')}</h2><p>{t('plug.hero.body')}</p><div className={css.heroStats}><span><b>{rows.length}</b>{t('plug.hero.plugins')}</span><span><b>{installed.length}</b>{t('plug.hero.installed')}</span></div></div><Illustration variant="automations" size={132} className={css.heroArt} /></Card>}
      <FilterBar filters={chips} value={cat} onChange={(c) => { setQuery('cat', c === 'all' ? null : c, { replace: true }) }} search={{ value: q, onChange: setQ, placeholder: canSearch ? t('plug.search') : t('plug.searchMissing') }} />
      {!canSearch && <Notice tone="info">{t('plug.searchMissing')}</Notice>}
      <StateGate isEmpty={list.length === 0 && !filtering && tab === 'installed'} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}
        skeleton={<div className={css.grid} aria-busy="true">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} height={188} radius={12} />)}</div>}
        empty={<EmptyState illustration="automations" title={t('plug.empty.installed')} body={t('plug.empty.installedBody')} primary={<Button variant="accent" onClick={() => { setQuery('tab', null) }}>{t('plug.browse')}</Button>} secondary={<Button onClick={() => { navigate('/plugins/install') }}>{t('plug.install')}</Button>} />}>
        {list.length === 0 ? <EmptyState compact illustration="search-none" title={t('plug.empty.discover')} body={t('plug.empty.discoverBody')} primary={<Button onClick={() => { setQ(''); setQuery('cat', null) }}>{t('plug.clear')}</Button>} /> : (
          <div className={css.grid}>
            {list.map((p) => {
              const m = metaOf(p.id)
              const hue = CAT_HUE[m?.category ?? ''] ?? 'indigo'
              return (
                <Card key={p.id} variant="tile" interactive className={css.pcard ?? ''} padded={false} onClick={() => { navigate(`/plugins/${p.id}`) }} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); navigate(`/plugins/${p.id}`) } }} role="button" aria-label={p.name} style={{ '--hue': `var(--dsx-cat-${hue})`, '--hue-tint': `var(--dsx-cat-${hue}-tint)`, '--hue-text': `var(--dsx-cat-${hue}-text)` } as React.CSSProperties}>
                  <div className={css.pHead}>
                    <span className={css.pTile}>{p.name.charAt(0)}</span>
                    <div className={css.pTitle}><strong>{p.name}</strong><span>{t('plug.by', { a: p.author })}</span></div>
                  </div>
                  <p className={css.pDesc}>{loc(p.desc)}</p>
                  <div className={css.pMeta}>
                    {m && <span className={css.catChip}>{t(`plug.cat.${m.category}`)}</span>}
                    <span className={css.rating}><IconStar size={12} />{ratingOf(p.id)}</span>
                    {m && <span>{t('plug.downloads', { n: f.num(m.downloads) })}</span>}
                  </div>
                  <div className={css.pFoot} onClick={(e) => { e.stopPropagation() }} onKeyDown={(e) => { e.stopPropagation() }}>
                    {isInstalled(p) ? <Switch label={p.enabled ? t('plug.enabled') : t('plug.disabled')} checked={p.enabled} onChange={(on) => { toggle(p, on) }} />
                      : <Button size="sm" variant="ghost" icon={<IconPuzzle size={14} />} onClick={() => { void actions.pluginManager.install(p.id).then(() => { toast({ title: t('plug.installedChip') + ': ' + p.name, tone: 'success' }) }).catch(() => { toast({ title: t('common.errorTitle'), tone: 'danger' }) }) }}>{t('plug.installBtn')}</Button>}
                    <Button size="sm" variant="ghost" onClick={() => { navigate(`/plugins/${p.id}`) }}>{t('plug.open')}</Button>
                  </div>
                </Card>
              )
            })}
          </div>
        )}
      </StateGate>
      {id && id !== 'install' && <Detail id={id} />}
      {installing && <InstallDialog />}
    </Page>
  )
}
