/**
 * Native DSH Plugin Manager & Market (`ui-plugin-manager/PluginManagerPage` + `ui-plugin-market/DiscoverSection`):
 * - Everything is a Plugin: Core Built-in Capabilities, Official Optional Bundles, and Installed/Market Packages.
 * - Zero route jumps: opening any plugin detail sheet or source install dialog stays in-place on `/plugins`.
 */
import { useEffect, useMemo, useState } from 'react'
import { Button, Checkbox, Dialog, EmptyState, Field, FilterBar, IconCheck, IconChevronDown, IconPlus, IconPuzzle, IconTrash, Menu, Notice, ProgressBar, Segmented, Select, Sheet, Skeleton, StatusChip, Switch, Tabs, TextInput, toast, confirm, type FilterChip } from '../../ds/index.ts'
import { loc as locText, useFormat, useLang, useLoc, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import { actions, store, useStore, type Plugin } from '../../store/index.ts'
import { PLUGIN_META, ensureCatalog, errorCode, useEntry, type ConfigValue, type InstallSource, type PluginMeta } from '../../store/domains/entry.ts'
import { AGENT_PLUGINS } from '../../store/domains/org.ts'
import { ErrorNotice, PasswordInput } from '../entry/parts.tsx'
import '../entry/i18n.ts'
import './i18n.ts'
import css from './plugins.module.css'

const metaOf = (id: string): PluginMeta | undefined => PLUGIN_META[id]
const isInstalled = (p: Plugin): boolean => p.kind === 'installed'
const SOURCES: InstallSource[] = ['package', 'git', 'tarball', 'path']
const CATS = ['all', 'integrations', 'data', 'productivity', 'dev'] as const

interface OfficialBundleDef {
  id: string
  pkgName: string
  title: { en: string; zh: string }
  desc: { en: string; zh: string }
  version: string
  beta?: boolean
  rows: { rowId: string; moduleName: string }[]
}

const OFFICIAL_BUNDLES: OfficialBundleDef[] = [
  {
    id: 'bd-auto-review',
    pkgName: '@moonweaveai/cantilune-experimental-auto-review',
    title: { en: 'Automated Diff Review', zh: '自动代码审查' },
    desc: { en: 'Runs verification checks and structured diff critique before completing a session turn.', zh: '在工作会话结束前自动运行变更检查与差异评审。' },
    version: '0.9.4',
    beta: true,
    rows: [{ rowId: 'auto-review', moduleName: '@moonweaveai/cantilune-experimental-auto-review' }],
  },
  {
    id: 'bd-voice-input',
    pkgName: '@moonweaveai/cantilune-experimental-voice-input-bundle',
    title: { en: 'Voice Input & Dictation', zh: '语音输入与转写' },
    desc: { en: 'Adds low-latency speech-to-text dictation to the conversation composer.', zh: '在输入框提供低延迟语音转文字输入能力。' },
    version: '0.9.4',
    beta: true,
    rows: [{ rowId: 'voice-input', moduleName: '@moonweaveai/cantilune-experimental-voice-input' }],
  },
  {
    id: 'bd-worktree',
    pkgName: '@moonweaveai/cantilune-experimental-tool-worktree',
    title: { en: 'Git Worktree Isolation', zh: 'Git Worktree 隔离工作树' },
    desc: { en: 'Executes parallel agent sessions in isolated Git worktrees without dirtying main.', zh: '让并行智能体会话在独立的 Git Worktree 中安全修改与验证。' },
    version: '0.9.4',
    beta: true,
    rows: [{ rowId: 'tool-worktree', moduleName: '@moonweaveai/cantilune-experimental-tool-worktree' }],
  },
  {
    id: 'bd-subagent-claude',
    pkgName: '@moonweaveai/cantilune-subagent-claude-code',
    title: { en: 'Claude Code Subagent Bridge', zh: 'Claude Code 子智能体桥接' },
    desc: { en: 'Delegates specialized coding subtasks to external Claude Code CLI workers.', zh: '支持将子任务委派给本地 Claude Code 运行时协同执行。' },
    version: '0.9.4',
    rows: [{ rowId: 'subagent-claude-code', moduleName: '@moonweaveai/cantilune-subagent-claude-code' }],
  },
]

function PermLine({ perm }: { perm: string }) {
  const t = useT()
  const [kind, ...rest] = perm.split(':')
  const x = rest.join(':')
  const key = kind === 'network' || kind === 'read' || kind === 'write' || kind === 'device' ? `plug.perm.${kind}` : null
  return <li>{key ? t(key, { x }) : <code>{perm}</code>}</li>
}

type DetailTarget =
  | { kind: 'core'; id: string }
  | { kind: 'bundle'; id: string }
  | { kind: 'plugin'; id: string }
  | null

function PluginDetailSheet({
  target,
  bundleState,
  onToggleBundle,
  onClose,
}: {
  target: DetailTarget
  bundleState: Record<string, boolean>
  onToggleBundle: (id: string, on: boolean) => void
  onClose: () => void
}) {
  const t = useT()
  const lang = useLang()
  const zh = lang === 'zh'
  const loc = useLoc()
  const f = useFormat()
  const plugins = useStore((s) => s.c.plugins)
  const cfg = useEntry((s) => (target?.kind === 'plugin' ? s.pluginConfig[target.id] : undefined))
  const [saved, setSaved] = useState(false)

  if (!target) return null

  if (target.kind === 'core') {
    const core = AGENT_PLUGINS.find((x) => x.id === target.id)
    if (!core) return null
    return (
      <Sheet open onClose={onClose} title={locText(core.name, lang)} subtitle={zh ? 'DSH 核心内置插件' : 'DSH Core Built-in Plugin'} width={500}
        footer={<Button onClick={onClose}>{t('common.close')}</Button>}>
        <div className={css.detailBody}>
          <div className={css.detailHead}>
            <span className={css.iconBox}>{core.id.replace('dsh-', '').slice(0, 2).toUpperCase()}</span>
            <div>
              <h3>{locText(core.name, lang)}</h3>
              <p className={css.pkgCode}>@moonweaveai/{core.id}</p>
            </div>
          </div>
          <section className={css.section}>
            <h4>{t('plug.detail.about')}</h4>
            <p>{locText(core.desc, lang)}</p>
          </section>
          <section className={css.section}>
            <h4>{zh ? '智能体授权说明' : 'Agent Permission Model'}</h4>
            <p>{zh ? '此内置插件默认在空间就绪；可在「组织与智能体」中为每个智能体单独设置「只读 / 每次询问 / 读写」权限。' : 'Available across the workspace; per-agent Read / Ask / Write permissions are configured in Org & Agents.'}</p>
          </section>
          <section className={css.section}>
            <h4>{zh ? '包含的 Cordis 模块' : 'Contributed Cordis Rows'}</h4>
            <div className={css.rowsBox}>
              <div className={css.moduleRow}>
                <div className={css.moduleMeta}>
                  <strong>{core.id}</strong>
                  <code>@moonweaveai/{core.id}</code>
                </div>
                <StatusChip status="done" label={zh ? '内置常驻' : 'Built-in'} />
              </div>
            </div>
          </section>
        </div>
      </Sheet>
    )
  }

  if (target.kind === 'bundle') {
    const b = OFFICIAL_BUNDLES.find((x) => x.id === target.id)
    if (!b) return null
    const enabled = bundleState[b.id] ?? true
    return (
      <Sheet open onClose={onClose} title={locText(b.title, lang)} subtitle={b.pkgName} width={500}
        footer={<Button onClick={onClose}>{t('common.close')}</Button>}>
        <div className={css.detailBody}>
          <div className={css.detailHead}>
            <span className={css.iconBox}>{locText(b.title, lang).slice(0, 1)}</span>
            <div style={{ flex: 1 }}>
              <h3>{locText(b.title, lang)}</h3>
              <p className={css.pkgCode}>{b.pkgName} · v{b.version}</p>
            </div>
            <Switch label={enabled ? t('plug.enabled') : t('plug.disabled')} checked={enabled} onChange={(v) => { onToggleBundle(b.id, v) }} />
          </div>
          <section className={css.section}>
            <h4>{t('plug.detail.about')}</h4>
            <p>{locText(b.desc, lang)}</p>
          </section>
          <section className={css.section}>
            <h4>{zh ? '包含的 Cordis 模块' : 'Contributed Cordis Rows'}</h4>
            <div className={css.rowsBox}>
              {b.rows.map((r) => (
                <div key={r.rowId} className={css.moduleRow}>
                  <div className={css.moduleMeta}>
                    <strong>{r.rowId}</strong>
                    <code>{r.moduleName}</code>
                  </div>
                  <Switch hideLabel label={r.rowId} checked={enabled} onChange={(v) => { onToggleBundle(b.id, v) }} />
                </div>
              ))}
            </div>
          </section>
        </div>
      </Sheet>
    )
  }

  const p = plugins.find((x) => x.id === target.id)
  const meta = metaOf(target.id)
  const set = (key: string, v: ConfigValue): void => {
    actions.pluginConfig.update(target.id, { [key]: v }).then(() => { setSaved(true); setTimeout(() => { setSaved(false) }, 1400) }).catch(() => { toast({ title: t('settings.saveFailed'), tone: 'danger' }) })
  }
  const toggle = (on: boolean): void => { if (p) actions.pluginManager.setBundleEnabled(p.id, on).catch(() => { toast({ title: t('plug.detail.enableFailed', { name: p.name }), tone: 'danger' }) }) }
  const remove = async (): Promise<void> => {
    if (!p) return
    const ok = await confirm({ title: t('plug.detail.remove') + ' ' + p.name, body: t('plug.detail.removeBody'), confirmLabel: t('plug.detail.remove'), tone: 'danger' })
    if (!ok) return
    try {
      const was = await actions.pluginConfig.uninstall(p.id)
      toast({ title: t('plug.detail.removed', { name: p.name }), tone: 'success', durationMs: 8000, action: { label: t('common.undo'), onClick: () => { void actions.pluginConfig.reinstall(p.id, was?.enabled ?? true).then(() => { toast({ title: t('plug.detail.restored', { name: p.name }), tone: 'info' }) }) } } })
      onClose()
    } catch { toast({ title: t('common.errorTitle'), tone: 'danger' }) }
  }

  return (
    <Sheet open onClose={onClose} title={p?.name ?? t('plug.title.detail')} width={500}
      footer={p && isInstalled(p) ? <><Button variant="danger-soft" icon={<IconTrash size={14} />} onClick={() => { void remove() }}>{t('plug.detail.remove')}</Button><Button onClick={onClose}>{t('common.close')}</Button></> : <Button onClick={onClose}>{t('common.close')}</Button>}>
      {!p ? <EmptyState title={t('plug.detail.notFound')} body={t('plug.detail.notFoundBody')} primary={<Button onClick={onClose}>{t('plug.detail.back')}</Button>} /> : (
        <div className={css.detailBody}>
          <div className={css.detailHead}>
            <span className={css.iconBox}>{p.name.charAt(0).toUpperCase()}</span>
            <div style={{ flex: 1 }}>
              <h3>{p.name}</h3>
              <p className={css.pkgCode}>{t('plug.by', { a: p.author })} · v{p.version}</p>
            </div>
            {isInstalled(p) ? (
              <Switch label={p.enabled ? t('plug.enabled') : t('plug.disabled')} checked={p.enabled} onChange={toggle} />
            ) : (
              <Button variant="accent" size="sm" onClick={() => { void actions.pluginManager.install(p.id).catch(() => { toast({ title: t('common.errorTitle'), tone: 'danger' }) }) }}>{t('plug.installBtn')}</Button>
            )}
          </div>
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
          <section className={css.section}>
            <h4>{t('plug.detail.info')}</h4>
            <dl className={css.meta}>
              <dt>{t('plug.detail.version')}</dt><dd>{p.version}</dd>
              <dt>{t('plug.detail.author')}</dt><dd>{p.author}</dd>
              {meta && <><dt>{t('plug.detail.category')}</dt><dd>{t(`plug.cat.${meta.category}`)}</dd><dt>{t('plug.detail.updated')}</dt><dd>{f.date(meta.updated)}</dd></>}
            </dl>
          </section>
        </div>
      )}
    </Sheet>
  )
}

function InstallDialog({ open, onClose, onOpenedPlugin }: { open: boolean; onClose: () => void; onOpenedPlugin: (id: string) => void }) {
  const t = useT()
  const inst = useEntry((s) => s.install)
  const [source, setSource] = useState<InstallSource>('package')
  const [spec, setSpec] = useState('')
  const [touched, setTouched] = useState(false)
  const [err, setErr] = useState<unknown>(null)
  const [trust, setTrust] = useState(false)
  const [mirror, setMirror] = useState<{ label: string; ms: number } | null>(null)
  const close = (): void => { actions.pluginInstall.cancel(); onClose() }
  useEffect(() => { if (open) { actions.pluginInstall.cancel(); actions.pluginMarket.fastestMirror().then(setMirror).catch(() => { setMirror(null) }) } }, [open])
  if (!open) return null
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
    : phase === 'done' ? <><Button variant="ghost" onClick={close}>{t('plug.i.close')}</Button><Button variant="accent" onClick={() => { actions.pluginInstall.cancel(); const id = 'pl-' + (plan?.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-'); onClose(); onOpenedPlugin(id) }}>{t('plug.i.openPlugin')}</Button></>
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
  const lang = useLang()
  const zh = lang === 'zh'
  const loc = useLoc()
  const plugins = useStore((s) => s.c.plugins)
  const [q, setQ] = useState('')
  const [addMenu, setAddMenu] = useState(false)
  const [installOpen, setInstallOpen] = useState(() => location.hash.includes('/plugins/install'))
  const [detail, setDetail] = useState<DetailTarget>(() => (params['id'] && params['id'] !== 'install' ? { kind: 'plugin', id: params['id'] } : null))
  const [bundleState, setBundleState] = useState<Record<string, boolean>>({
    'bd-auto-review': true,
    'bd-voice-input': false,
    'bd-worktree': true,
    'bd-subagent-claude': true,
  })

  // Default to native DSH `installed` management view; switchable to `discover` market tab.
  const tab = query.get('tab') === 'discover' ? 'discover' : 'installed'
  const cat = (query.get('cat') ?? 'all') as (typeof CATS)[number]
  useEffect(() => { ensureCatalog() }, [])

  const rows = useMemo(() => plugins.filter((p) => p.kind !== 'builtin' && !p.deletedAt), [plugins])
  const installed = rows.filter(isInstalled)
  const s = q.trim().toLowerCase()

  const filteredMarket = rows.filter((p) => {
    const m = metaOf(p.id)
    return (cat === 'all' || m?.category === cat) && (!s || p.name.toLowerCase().includes(s) || loc(p.desc).toLowerCase().includes(s))
  })
  const filteredCore = AGENT_PLUGINS.filter((c) => !s || locText(c.name, lang).toLowerCase().includes(s) || c.id.toLowerCase().includes(s))
  const filteredBundles = OFFICIAL_BUNDLES.filter((b) => !s || locText(b.title, lang).toLowerCase().includes(s) || b.pkgName.toLowerCase().includes(s))
  const filteredInstalled = installed.filter((p) => !s || p.name.toLowerCase().includes(s) || loc(p.desc).toLowerCase().includes(s))

  const canSearch = store.hasMethod('pluginMarket.search')
  const chips: FilterChip[] = CATS.map((c) => ({ id: c, label: t(`plug.cat.${c}`), ...(c === 'all' ? {} : { count: rows.filter((p) => metaOf(p.id)?.category === c).length }) }))
  const toggle = (p: Plugin, on: boolean): void => { actions.pluginManager.setBundleEnabled(p.id, on).catch(() => { toast({ title: t('plug.detail.enableFailed', { name: p.name }), tone: 'danger' }) }) }

  const closeDetail = (): void => {
    setDetail(null)
    if (params['id']) navigate(ROUTES.plugins, { replace: true })
  }
  const closeInstall = (): void => {
    setInstallOpen(false)
    if (location.hash.includes('/plugins/install')) navigate(ROUTES.plugins, { replace: true })
  }

  const addBtn = (
    <Menu
      open={addMenu}
      onClose={() => { setAddMenu(false) }}
      align="end"
      anchor={
        <Button variant="accent" icon={<IconPlus size={14} />} aria-haspopup="menu" aria-expanded={addMenu} onClick={() => { setAddMenu((v) => !v) }}>
          {zh ? '从来源安装' : 'Install from source'}<IconChevronDown size={13} />
        </Button>
      }
      items={[
        { id: 'pkg', label: zh ? 'npm 包 / Git 仓库 / 本地目录' : 'Package, Git or local path', icon: <IconPuzzle size={14} /> },
        { id: 'market', label: zh ? '浏览插件市场' : 'Browse plugin market', icon: <IconPlus size={14} /> },
      ]}
      onSelect={(id) => {
        setAddMenu(false)
        if (id === 'pkg') setInstallOpen(true)
        else setQuery('tab', 'discover', { replace: true })
      }}
    />
  )

  return (
    <Page
      title={zh ? '插件中心' : 'Plugins'}
      subtitle={zh ? 'DSH 原生插件管理：统一管理核心内置能力、官方扩展包与外部市场插件。' : 'Native DSH plugin management: unified built-in capabilities, official bundles, and market packages.'}
      actions={addBtn}
      tabs={
        <Tabs
          appearance="underline"
          value={tab}
          onChange={(v) => { setQuery('tab', v === 'installed' ? null : v, { replace: true }) }}
          label={t('plug.title')}
          items={[
            { value: 'installed', label: zh ? '已安装与内置能力' : 'Installed & built-in', count: AGENT_PLUGINS.length + OFFICIAL_BUNDLES.length + installed.length },
            { value: 'discover', label: t('plug.tab.discover'), count: rows.length },
          ]}
        />
      }
    >
      <FilterBar
        {...(tab === 'discover' ? { filters: chips, value: cat, onChange: (c: string) => { setQuery('cat', c === 'all' ? null : c, { replace: true }) } } : {})}
        search={{ value: q, onChange: setQ, placeholder: canSearch ? t('plug.search') : t('plug.searchMissing') }}
      />

      <StateGate isEmpty={false} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}
        skeleton={<div className={css.cards} aria-busy="true">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} height={74} radius={12} />)}</div>}
        empty={null}>
        {tab === 'installed' ? (
          <div className={css.groupList}>
            {filteredCore.length > 0 && (
              <section className={css.group}>
                <div className={css.groupHead}>
                  <h2 className={css.groupTitle}>{zh ? '核心内置能力（智能体按需授权）' : 'Core Built-in Capabilities'}</h2>
                  <span className={css.groupCount}>{filteredCore.length}</span>
                </div>
                <ul className={css.cards}>
                  {filteredCore.map((c) => (
                    <li key={c.id} className={css.card} onClick={() => { setDetail({ kind: 'core', id: c.id }) }}>
                      <span className={css.iconBox}>{c.id.replace('dsh-', '').slice(0, 2).toUpperCase()}</span>
                      <div className={css.cardMain}>
                        <div className={css.cardTitleRow}>
                          <strong className={css.cardName}>{locText(c.name, lang)}</strong>
                          <span className={css.pkgTag}>{zh ? '内置' : 'Built-in'}</span>
                        </div>
                        <p className={css.cardDesc}>{locText(c.desc, lang)}</p>
                      </div>
                      <div className={css.cardEnd}>
                        <StatusChip status="done" label={zh ? '就绪' : 'Ready'} />
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {filteredBundles.length > 0 && (
              <section className={css.group}>
                <div className={css.groupHead}>
                  <h2 className={css.groupTitle}>{zh ? '官方扩展包（Bundles）' : 'Official Optional Bundles'}</h2>
                  <span className={css.groupCount}>{filteredBundles.length}</span>
                </div>
                <ul className={css.cards}>
                  {filteredBundles.map((b) => {
                    const enabled = bundleState[b.id] ?? true
                    return (
                      <li key={b.id} className={css.card} onClick={() => { setDetail({ kind: 'bundle', id: b.id }) }}>
                        <span className={css.iconBox}>{locText(b.title, lang).slice(0, 1)}</span>
                        <div className={css.cardMain}>
                          <div className={css.cardTitleRow}>
                            <strong className={css.cardName}>{locText(b.title, lang)}</strong>
                            {b.beta && <span className={css.betaTag}>Beta</span>}
                          </div>
                          <p className={css.cardDesc}>{locText(b.desc, lang)}</p>
                        </div>
                        <div className={css.cardEnd} onClick={(e) => { e.stopPropagation() }}>
                          <Switch hideLabel label={locText(b.title, lang)} checked={enabled} onChange={(v) => { setBundleState((prev) => ({ ...prev, [b.id]: v })) }} />
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )}

            <section className={css.group}>
              <div className={css.groupHead}>
                <h2 className={css.groupTitle}>{zh ? '外部服务集成与已安装插件' : 'Installed Integrations & Packages'}</h2>
                <span className={css.groupCount}>{filteredInstalled.length}</span>
              </div>
              {filteredInstalled.length === 0 ? (
                <EmptyState compact illustration="automations" title={t('plug.empty.installed')} body={t('plug.empty.installedBody')} primary={<Button size="sm" variant="accent" onClick={() => { setQuery('tab', 'discover', { replace: true }) }}>{t('plug.browse')}</Button>} />
              ) : (
                <ul className={css.cards}>
                  {filteredInstalled.map((p) => (
                    <li key={p.id} className={css.card} onClick={() => { setDetail({ kind: 'plugin', id: p.id }) }}>
                      <span className={css.iconBox}>{p.name.charAt(0).toUpperCase()}</span>
                      <div className={css.cardMain}>
                        <div className={css.cardTitleRow}>
                          <strong className={css.cardName}>{p.name}</strong>
                          <span className={css.pkgTag}>v{p.version}</span>
                        </div>
                        <p className={css.cardDesc}>{loc(p.desc)}</p>
                      </div>
                      <div className={css.cardEnd} onClick={(e) => { e.stopPropagation() }}>
                        <Switch hideLabel label={p.name} checked={p.enabled} onChange={(on) => { toggle(p, on) }} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        ) : (
          filteredMarket.length === 0 ? (
            <EmptyState compact illustration="search-none" title={t('plug.empty.discover')} body={t('plug.empty.discoverBody')} primary={<Button onClick={() => { setQ(''); setQuery('cat', null, { replace: true }) }}>{t('plug.clear')}</Button>} />
          ) : (
            <ul className={css.cards}>
              {filteredMarket.map((p) => {
                const m = metaOf(p.id)
                return (
                  <li key={p.id} className={css.card} onClick={() => { setDetail({ kind: 'plugin', id: p.id }) }}>
                    <span className={css.iconBox}>{p.name.charAt(0).toUpperCase()}</span>
                    <div className={css.cardMain}>
                      <div className={css.cardTitleRow}>
                        <strong className={css.cardName}>{p.name}</strong>
                        <span className={css.pkgTag}>v{p.version}</span>
                        {m && <span className={css.pkgTag}>{t(`plug.cat.${m.category}`)}</span>}
                      </div>
                      <p className={css.cardDesc}>{loc(p.desc)}</p>
                    </div>
                    <div className={css.cardEnd} onClick={(e) => { e.stopPropagation() }}>
                      {isInstalled(p) ? (
                        <Switch hideLabel label={p.name} checked={p.enabled} onChange={(on) => { toggle(p, on) }} />
                      ) : (
                        <Button size="sm" variant="secondary" onClick={() => { void actions.pluginManager.install(p.id).then(() => { toast({ title: t('plug.installedChip') + ': ' + p.name, tone: 'success' }) }).catch(() => { toast({ title: t('common.errorTitle'), tone: 'danger' }) }) }}>
                          {t('plug.installBtn')}
                        </Button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )
        )}
      </StateGate>

      <PluginDetailSheet
        target={detail}
        bundleState={bundleState}
        onToggleBundle={(bid, on) => { setBundleState((prev) => ({ ...prev, [bid]: on })) }}
        onClose={closeDetail}
      />
      <InstallDialog open={installOpen} onClose={closeInstall} onOpenedPlugin={(pid) => { setDetail({ kind: 'plugin', id: pid }) }} />
    </Page>
  )
}
