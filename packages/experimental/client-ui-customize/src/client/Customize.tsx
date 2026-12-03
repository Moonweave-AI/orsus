/* oxlint-disable @stylistic/max-len -- concise JSX rows keep layout readable */
/** Customize hub: unified Installed / Marketplace views, category filter pills, 2-column shelf cards, curated MCP templates, and direct full detail pages. */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  CheckCircle2, ChevronDown, Download, MoreHorizontal, Plug, Plus, Rss, Sparkles, Upload,
} from 'lucide-react'
import {
  Dialog, IconChecklistOutlineRegular, IconCloseOutlineRegular, IconDownloadOutlineRegular,
  IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular, IconSparkleRegular,
  IconWarningTriangleOutlineRegular, Toast, lab,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/dsh-client-ui-slots'
import type { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain/types'
import type { CustomizeController, CustomizeModel, InstallPluginOptions, Outcome, PluginAccessLevel } from './controller.ts'
import { connectorBrandOf, iconToneOf, pluginIcon } from './icons.ts'
import type { CustomizeKey, CustomizeT } from './locales.ts'
import {
  MCP_CONNECTOR_TEMPLATES, matchConnectorBrand, templateToPluginEntity, type McpConnectorTemplate,
} from './mcp-templates.ts'
import {
  ConfigSlotMount, humanizePluginName, localizedPluginCopy, PluginPage, type ConfigFormGetter, type PluginConfigRenderSlot,
} from './PluginPage.tsx'
import { SkillDetailPage } from './SkillDetailPage.tsx'
import { SquircleGlyph } from './SquircleGlyph.tsx'
import type {
  ConfigSlotsSnapshot, CustomizeNavTarget, MarketClient, MarketSearchEntry, PluginCategory, PluginEntity, SkillEntity,
} from './types.ts'
import css from './Customize.module.css'

const {
  Badge, Button, Chip, EmptyState, ErrorState, I, Menu, PageFrame, PageHeader,
  Segmented, Skeleton, Switch,
} = lab

const isDedicatedFeedItem = (item: PluginEntity): boolean => item.id === 'feeds'

const CATEGORY_KEYS: Readonly<Record<PluginCategory, CustomizeKey>> = {
  messaging: 'cat.messaging',
  coding: 'cat.coding',
  multimodal: 'cat.multimodal',
  'search-data': 'cat.search-data',
  devtools: 'cat.devtools',
  core: 'cat.core',
}

/** Services the registration injects into {@link Customize}. */
export interface CustomizeInjected {
  readonly commands: CustomizeController
  readonly market?: MarketClient | undefined
  readonly getConfigForm?: ConfigFormGetter | undefined
  readonly openAutomations?: (() => void) | undefined
}

/** Props of the page; hooks are bound by the slot renderer. */
export interface CustomizeProps extends CustomizeInjected {
  readonly t: CustomizeT
  readonly useModel: SnapshotSelectorHook<CustomizeModel>
  readonly useNav?: SnapshotSelectorHook<CustomizeNavTarget> | undefined
  readonly useConfigSlots?: SnapshotSelectorHook<ConfigSlotsSnapshot> | undefined
  readonly renderSlot?: PluginConfigRenderSlot | undefined
}

type HubView = 'installed' | 'marketplace'
type InstalledFilter = 'all' | 'plugins' | 'connectors' | 'skills' | 'feeds'
type MarketFilter = 'all' | 'plugins' | 'connectors'

type OpenPage =
  | { readonly kind: 'plugin'; readonly id: string; readonly template?: McpConnectorTemplate; readonly marketEntry?: MarketSearchEntry }
  | { readonly kind: 'skill'; readonly id: string }

type Notice = {
  readonly text: string
  readonly tone?: 'success' | 'danger' | undefined
  readonly undo?: (() => Promise<Outcome>) | undefined
}

type Dlg =
  | { readonly kind: 'skill'; readonly skill?: SkillEntity }
  | { readonly kind: 'remove'; readonly item: PluginEntity }
  | { readonly kind: 'delete'; readonly skill: SkillEntity }
  | { readonly kind: 'source' }
  | { readonly kind: 'addConnector'; readonly template?: McpConnectorTemplate }
  | { readonly kind: 'exchange'; readonly mode: 'export-plugins' | 'import-plugins' | 'export-mcp' | 'import-mcp'; readonly initial: string }

const matches = (query: string, ...texts: readonly (string | undefined)[]): boolean =>
  query.trim() === '' || texts.some(text => text !== undefined && text.toLowerCase().includes(query.trim().toLowerCase()))

const needsAttention = (item: PluginEntity): boolean =>
  (item.error !== undefined && item.error !== '') || item.conn === 'error' || item.conn === 'signin'

const scopeLabel = (t: CustomizeT, scope: SkillEntity['scope']): string =>
  scope === 'space' ? t('space') : scope === 'personal' ? t('personal') : t('fromPlugin')

function marketCopy(entry: MarketSearchEntry, t: CustomizeT): { readonly name: string; readonly desc: string } {
  const zh = t('locale.code') === 'zh'
  const rawName = zh ? (entry.titleLocalized?.zh ?? entry.titleLocalized?.en ?? entry.name) : (entry.titleLocalized?.en ?? entry.name)
  return {
    name: humanizePluginName(rawName),
    desc: zh ? (entry.descLocalized?.zh ?? entry.descLocalized?.en ?? entry.desc) : (entry.descLocalized?.en ?? entry.desc),
  }
}

function marketEntryToEntity(entry: MarketSearchEntry, t: CustomizeT): PluginEntity {
  const copy = marketCopy(entry, t)
  return {
    id: entry.id as EntityId,
    rev: 0,
    kind: 'plugin',
    group: 'bundle',
    name: copy.name,
    desc: copy.desc,
    tier: entry.official ? 'official' : 'workspace',
    installed: entry.installed,
    on: entry.installed,
    ...(entry.version === undefined ? {} : { version: entry.version }),
    agents: [],
  }
}

function ShelfSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <div className={css.shelfGrid} aria-busy="true" aria-label={label}>
      {[0, 1, 2, 3, 4, 5].map(card => (
        <div key={card} className={css.shelfCard}>
          <Skeleton h={40} w={40} r={10} />
          <div className={css.skText}>
            <Skeleton h={14} w={130 + (card % 3) * 24} />
            <Skeleton h={11} w={210 + (card % 2) * 30} />
          </div>
        </div>
      ))}
    </div>
  )
}

function GroupHead({ label, n }: { readonly label: string; readonly n: number }): ReactNode {
  return <div className={css.gh}><span>{label}</span><span className={css.n}>{n}</span></div>
}

function FeedsSection({
  t, configSlots, renderSlot, getConfigForm, searchQuery,
}: {
  readonly t: CustomizeT
  readonly configSlots: ConfigSlotsSnapshot
  readonly renderSlot?: PluginConfigRenderSlot | undefined
  readonly getConfigForm?: ConfigFormGetter | undefined
  readonly searchQuery: string
}): ReactNode {
  useEffect(() => {
    if (typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent('dsh:feed-query-sync', { detail: { query: searchQuery, submit: false } }))
  }, [searchQuery])

  if (renderSlot === undefined || !configSlots.itemIds.includes('feed')) {
    return <EmptyState icon={Rss} title={t('channelsFeeds')} desc={t('channel.feedUnavailable')} />
  }
  return (
    <div data-feed-query={searchQuery}>
      <ConfigSlotMount
        bare
        slotName="plugins.item"
        entryKey="feed"
        formNamespace="feed"
        renderSlot={renderSlot}
        getConfigForm={getConfigForm}
      />
    </div>
  )
}

function PluginShelfCard({
  t, item, onOpen, onEnable, onInstall,
}: {
  readonly t: CustomizeT
  readonly item: PluginEntity
  readonly onOpen: () => void
  readonly onEnable: (id: string, on: boolean) => void
  readonly onInstall: (id: string) => void
}): ReactNode {
  const copy = localizedPluginCopy(item, t)
  const locked = item.tier === 'core' || item.readOnly === true
  const sourcePill = item.tier === 'core' ? t('builtIn') : item.tier === 'workspace' ? t('space') : t('official')
  return (
    <div className={css.shelfCard} data-dim={item.installed && !item.on ? 'true' : undefined}>
      <button type="button" className={css.shelfHit} aria-label={copy.name} onClick={onOpen}>
        <SquircleGlyph
          icon={pluginIcon(item)}
          src={item.icon}
          brand={connectorBrandOf(item)}
          tone={iconToneOf(item)}
          size="md"
        />
        <span className={css.shelfBody}>
          <span className={css.shelfTop}>
            <span className={`${css.shelfTitle} ${css.trunc}`}>{copy.name}</span>
          </span>
          {item.error !== undefined && item.error !== ''
            ? <span className={css.rs} data-v="danger"><I icon={IconWarningTriangleOutlineRegular} size={12} /><span className={css.trunc}>{item.error}</span></span>
            : copy.desc !== '' && <span className={css.cardDs}>{copy.desc}</span>}
        </span>
      </button>
      <div className={css.shelfFooter}>
        <span className={css.shelfPills}>
          <Badge v={item.tier === 'official' ? 'accent' : 'outline'}>{sourcePill}</Badge>
          {item.category !== undefined && <Badge v="outline">{t(CATEGORY_KEYS[item.category])}</Badge>}
          {item.exp === true && <Badge v="info">{t('experimental')}</Badge>}
        </span>
        <div className={css.shelfAct}>
          {!item.installed ? (
            <Button size="sm" icon={IconDownloadOutlineRegular} onClick={() => { onInstall(item.id) }}>{t('install')}</Button>
          ) : item.tier === 'core' ? (
            <span className={css.always}>{t('alwaysOn')}</span>
          ) : locked ? (
            <span className={css.always}>{t('readOnlyRuntime')}</span>
          ) : (
            <Switch label={t('enable', { name: copy.name })} checked={item.on} onChange={(on) => { onEnable(item.id, on) }} />
          )}
        </div>
      </div>
    </div>
  )
}

function ConnectorShelfCard({
  t, item, onOpen, onEnable, onInstall, onReauth,
}: {
  readonly t: CustomizeT
  readonly item: PluginEntity
  readonly onOpen: () => void
  readonly onEnable: (id: string, on: boolean) => void
  readonly onInstall: (id: string) => void
  readonly onReauth: (id: string) => void
}): ReactNode {
  const off = !item.installed || !item.on
  const toolCount = item.tools?.length ?? 0
  return (
    <div className={css.shelfCard} data-dim={off ? 'true' : undefined}>
      <button type="button" className={css.shelfHit} aria-label={item.name} onClick={onOpen}>
        <SquircleGlyph
          icon={pluginIcon(item)}
          src={item.icon}
          brand={connectorBrandOf(item)}
          tone={iconToneOf(item)}
          size="md"
        />
        <span className={css.shelfBody}>
          <span className={css.shelfTop}>
            <span className={`${css.shelfTitle} ${css.trunc}`}>{item.name}</span>
          </span>
          {!off && needsAttention(item) ? (
            <span className={css.rs} data-v={item.conn === 'error' ? 'danger' : undefined}>
              <I icon={IconWarningTriangleOutlineRegular} size={12} />
              <span className={css.trunc}>{item.connNote ?? t('needsSignIn')}</span>
            </span>
          ) : (
            <span className={css.cardDs}>{item.desc || t('connector')}</span>
          )}
        </span>
      </button>
      <div className={css.shelfFooter}>
        <span className={css.shelfPills}>
          <Badge v="outline">{item.transport === 'stdio' ? t('connectorTransportStdio') : t('connectorTransportHttp')}</Badge>
          {toolCount > 0 && <Badge v="outline">{t('connectorToolsCount', { n: toolCount })}</Badge>}
          {!off && item.conn === 'ok' && (
            <span className={css.state} data-v="success"><span className={css.dot} data-v="success" />{t('connected')}</span>
          )}
        </span>
        <div className={css.shelfAct}>
          {!off && item.conn === 'signin' && <Button size="sm" onClick={() => { onReauth(item.id) }}>{t('reauthorize')}</Button>}
          {!off && item.conn === 'error' && <Button size="sm" icon={IconRefreshOutlineRegular} onClick={() => { onReauth(item.id) }}>{t('retry')}</Button>}
          {!off && item.conn === 'ok' && <Switch label={t('enable', { name: item.name })} checked onChange={(on) => { onEnable(item.id, on) }} />}
          {off && (
            <Button size="sm" onClick={() => { if (item.installed) onEnable(item.id, true); else onInstall(item.id) }}>
              {t('connect')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

function TemplateConnectorCard({
  t, tpl, connected, onOpen, onConnect,
}: {
  readonly t: CustomizeT
  readonly tpl: McpConnectorTemplate
  readonly connected: boolean
  readonly onOpen: () => void
  readonly onConnect: () => void
}): ReactNode {
  return (
    <div className={css.shelfCard}>
      <button type="button" className={css.shelfHit} aria-label={tpl.name} onClick={onOpen}>
        <SquircleGlyph icon={Plug} brand={tpl.slug} tone={tpl.slug} size="md" />
        <span className={css.shelfBody}>
          <span className={css.shelfTop}>
            <span className={`${css.shelfTitle} ${css.trunc}`}>{tpl.name}</span>
          </span>
          <span className={css.cardDs}>{t(tpl.descKey)}</span>
        </span>
      </button>
      <div className={css.shelfFooter}>
        <span className={css.shelfPills}>
          <Badge v="outline">{tpl.transport === 'stdio' ? t('connectorTransportStdio') : t('connectorTransportHttp')}</Badge>
          <Badge v="outline">{t('connector')}</Badge>
        </span>
        <div className={css.shelfAct}>
          {connected
            ? <span className={css.state} data-v="success"><span className={css.dot} data-v="success" />{t('connected')}</span>
            : <Button size="sm" onClick={onConnect}>{t('connect')}</Button>}
        </div>
      </div>
    </div>
  )
}

function SkillShelfCard({
  t, skill, onOpen, onToggle,
}: {
  readonly t: CustomizeT
  readonly skill: SkillEntity
  readonly onOpen: () => void
  readonly onToggle: (id: string, on: boolean) => void
}): ReactNode {
  const zh = t('locale.code') === 'zh'
  const displayName = zh ? (skill.name[0] || skill.name[1]) : (skill.name[1] || skill.name[0])
  const displayDesc = zh ? (skill.desc[0] || skill.desc[1]) : (skill.desc[1] || skill.desc[0])
  return (
    <div className={css.shelfCard} data-dim={!skill.on ? 'true' : undefined}>
      <button type="button" className={css.shelfHit} aria-label={displayName} onClick={onOpen}>
        <SquircleGlyph icon={IconSparkleRegular} tone="skill" size="md" />
        <span className={css.shelfBody}>
          <span className={css.shelfTop}>
            <span className={`${css.shelfTitle} ${css.mono} ${css.trunc}`}>{displayName}</span>
          </span>
          <span className={css.cardDs}>{displayDesc}</span>
        </span>
      </button>
      <div className={css.shelfFooter}>
        <span className={css.shelfPills}>
          <Badge v="outline">{scopeLabel(t, skill.scope)}</Badge>
          {skill.draft === true && <Badge v="warning">{t('draft')}</Badge>}
        </span>
        <div className={css.shelfAct}>
          <Switch label={t('enable', { name: displayName })} checked={skill.on} onChange={(on) => { onToggle(skill.id, on) }} />
        </div>
      </div>
    </div>
  )
}

function HttpAllowlistSection({
  t, getConfigForm, onSaved,
}: {
  readonly t: CustomizeT
  readonly getConfigForm?: ConfigFormGetter | undefined
  readonly onSaved: () => void
}): ReactNode {
  const formRef = getConfigForm?.('automations')
  const subscribe = useCallback((listener: () => void) => formRef?.subscribe(listener) ?? (() => undefined), [formRef])
  const getSnapshot = useCallback(() => formRef?.getSnapshot(), [formRef])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot)
  const rawHosts = snapshot?.value?.['httpAllowedHosts']
  const hosts = useMemo(() => (Array.isArray(rawHosts) ? rawHosts.filter((h): h is string => typeof h === 'string') : []), [rawHosts])
  const [hostInput, setHostInput] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const allowAll = hosts.includes('*')

  const commit = async (nextHosts: readonly string[]): Promise<void> => {
    if (formRef === undefined || snapshot === undefined) return
    setSaving(true)
    setError(null)
    try {
      const accepted = await formRef.set('httpAllowedHosts', [...nextHosts])
      if (accepted) onSaved()
      else setError(t('reason.generic'))
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('reason.generic'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className={css.allowlistBox} aria-label={t('httpAllowlistTitle')}>
      <div className={css.nm}>{t('httpAllowlistTitle')}</div>
      <div className={css.ds}>{t('httpAllowlistDesc')}</div>
      {formRef === undefined ? (
        <div className={css.caption}>{t('httpAllowlistUnavailable')}</div>
      ) : (
        <>
          <div className={css.allowlistRow}>
            <Switch
              label={t('httpAllowlistAllowAll')}
              checked={allowAll}
              disabled={saving}
              onChange={(checked) => {
                const rest = hosts.filter(h => h !== '*')
                void commit(checked ? ['*', ...rest] : rest)
              }}
            />
            <span className={css.ds}>{t('httpAllowlistAllowAll')}</span>
          </div>
          <div className={css.allowlistRow}>
            <lab.Input
              aria-label={t('httpAllowlistTitle')}
              value={hostInput}
              onChange={(event) => { setHostInput(event.target.value) }}
              placeholder={t('httpAllowlistPlaceholder')}
            />
            <Button
              size="sm"
              disabled={saving || hostInput.trim() === ''}
              onClick={() => {
                const candidate = hostInput.trim()
                if (candidate === '' || hosts.includes(candidate)) { setHostInput(''); return }
                setHostInput('')
                void commit([...hosts, candidate])
              }}
            >{t('httpAllowlistAdd')}</Button>
          </div>
          {error !== null && <div className={css.banner} data-v="danger" role="alert">{error}</div>}
          {hosts.length === 0 ? (
            <div className={css.caption}>{t('httpAllowlistEmpty')}</div>
          ) : (
            <div className={css.chips}>
              {hosts.map(host => (
                <Chip key={host} on onClick={() => { void commit(hosts.filter(h => h !== host)) }}>{`${host} ×`}</Chip>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}

const NAME = /^[a-z0-9][a-z0-9-]{0,47}$/
const BODY_MAX = 4000

function SkillEditor({
  t, model, skill, onClose, onSave,
}: {
  readonly t: CustomizeT
  readonly model: CustomizeModel
  readonly skill: SkillEntity | undefined
  readonly onClose: () => void
  readonly onSave: (draft: { name: string; desc: string; body: string; scope: 'space' | 'personal'; agents: string[] }) => Promise<Outcome>
}): ReactNode {
  const [name, setName] = useState(skill?.name[1] ?? '')
  const [desc, setDesc] = useState(skill?.desc[1] ?? '')
  const [body, setBody] = useState(skill?.body ?? '')
  const [scope, setScope] = useState<'space' | 'personal'>(skill?.scope === 'personal' ? 'personal' : 'space')
  const [agents, setAgents] = useState<string[]>([...skill?.agents ?? []])
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const clash = model.skills.some(other => other.id !== skill?.id && other.name[1] === name)
  const nameError = name === '' ? undefined : !NAME.test(name) ? t('lowercaseLettersDigitsAndHyphens') : clash ? t('aSkillWithThisName') : undefined
  const over = body.length > BODY_MAX
  const ok = name !== '' && nameError === undefined && desc.trim() !== '' && body.trim() !== '' && !over && !busy
  const save = (): void => {
    if (!ok) return
    setBusy(true)
    setSubmitError(null)
    void onSave({ name, desc, body, scope, agents }).then((outcome) => {
      setBusy(false)
      if (outcome.ok) onClose()
      else setSubmitError(t(outcome.key))
    })
  }
  const discard = { title: t('discardUnsavedChanges'), body: t('yourEditsToThisSkill'), confirm: t('discard'), cancel: t('keepEditing') }
  return (
    <Dialog title={skill === undefined ? t('newSkill') : t('editSkill')} description={t('aSkillIsWrittenInstructions')} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={save}
      dirty={name !== '' || desc !== '' || body !== ''} discard={discard}
      footer={<><Button v="ghost" onClick={onClose}>{t('cancel')}</Button><Button v="primary" kbd="⌘↵" aria-label={skill === undefined ? t('create') : t('save')} disabled={!ok} onClick={save}>{skill === undefined ? t('create') : t('save')}</Button></>}>
      <div className={css.form}>
        {submitError !== null && <div className={css.banner} data-v="danger" role="alert"><I icon={IconWarningTriangleOutlineRegular} size={14} /><span>{submitError}</span></div>}
        <lab.Field label={t('name')} {...nameError === undefined ? { hint: t('agentsUseThisNameTo2') } : { error: nameError }}><lab.Input value={name} onChange={(event) => { setName(event.target.value) }} placeholder={t('skillNamePlaceholder')} /></lab.Field>
        <lab.Field label={t('description')} hint={t('oneSentenceWhenShouldThis')}><lab.Input value={desc} onChange={(event) => { setDesc(event.target.value) }} /></lab.Field>
        <div className={css.fieldGroup}>
          <div className={css.fieldLabel}>{t('scope')}</div>
          <div className={css.chips} role="group" aria-label={t('scope')}>
            <Chip on={scope === 'space'} onClick={() => { setScope('space') }}>{t('spaceAllMembersAndAgents')}</Chip>
            <Chip on={scope === 'personal'} onClick={() => { setScope('personal') }}>{t('personalOnlyMe')}</Chip>
          </div>
        </div>
        <lab.Field label={t('skillFileLabel')} {...over ? { error: t('charactersOver', { n: body.length - BODY_MAX }) } : { hint: `${body.length} / ${BODY_MAX}` }}><textarea className={css.area} rows={8} value={body} onChange={(event) => { setBody(event.target.value) }} aria-label={t('skillFileLabel')} /></lab.Field>
        {model.agents.length > 0 && (
          <div className={css.fieldGroup}>
            <div className={css.fieldLabel}>{t('whichAgentsCanUseIt')}</div>
            <div className={css.chips} role="group" aria-label={t('whichAgentsCanUseIt')}>{model.agents.map(agent => <Chip key={agent.id} on={agents.includes(agent.id)} onClick={() => { setAgents(agents.includes(agent.id) ? agents.filter(id => id !== agent.id) : [...agents, agent.id]) }}>{agent.name}</Chip>)}</div>
          </div>
        )}
      </div>
    </Dialog>
  )
}

function SourceDialog({
  t, onClose, onInstall,
}: {
  readonly t: CustomizeT
  readonly onClose: () => void
  readonly onInstall: (spec: string) => Promise<Outcome>
}): ReactNode {
  const [kind, setKind] = useState<'git' | 'npm' | 'local'>('git')
  const [spec, setSpec] = useState('')
  const [trusted, setTrusted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const valid = spec.trim() !== '' && trusted && !busy
  const placeholder = kind === 'git' ? t('sourceGitPlaceholder') : kind === 'npm' ? t('sourceNpmPlaceholder') : t('sourceLocalPlaceholder')
  const submit = (): void => {
    if (!valid) return
    setBusy(true)
    setSubmitError(null)
    void onInstall(spec.trim()).then((outcome) => {
      setBusy(false)
      if (outcome.ok) onClose()
      else setSubmitError(t(outcome.key))
    })
  }
  return (
    <Dialog title={t('installFromSource')} description={t('sourceWarning')} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={submit}
      footer={<><Button v="ghost" onClick={onClose}>{t('cancel')}</Button><Button v="primary" kbd="⌘↵" aria-label={t('install')} disabled={!valid} onClick={submit}>{t('install')}</Button></>}>
      <div className={css.form}>
        {submitError !== null && <div className={css.banner} data-v="danger" role="alert"><I icon={IconWarningTriangleOutlineRegular} size={14} /><span>{submitError}</span></div>}
        <div className={css.fieldGroup}>
          <div className={css.fieldLabel}>{t('source')}</div>
          <Segmented variant="light" value={kind} onChange={setKind} items={[
            { id: 'git', label: t('sourceGit') },
            { id: 'npm', label: t('sourceNpm') },
            { id: 'local', label: t('sourceLocal') },
          ]} />
        </div>
        <lab.Field label={t('sourceUrlLabel')}>
          <lab.Input
            value={spec}
            onChange={(event) => { setSpec(event.target.value) }}
            placeholder={placeholder}
          />
        </lab.Field>
        <label className={css.checkRow}>
          <input type="checkbox" checked={trusted} onChange={(event) => { setTrusted(event.target.checked) }} />
          <span>{t('sourceTrustLabel')}</span>
        </label>
      </div>
    </Dialog>
  )
}

type TestState =
  | { readonly status: 'idle' }
  | { readonly status: 'testing' }
  | { readonly status: 'ok'; readonly message: string }
  | { readonly status: 'error'; readonly message: string }

function AddConnectorDialog({
  t, initialTemplate, onClose, onAdd, onTest,
}: {
  readonly t: CustomizeT
  readonly initialTemplate?: McpConnectorTemplate | undefined
  readonly onClose: () => void
  readonly onAdd: (id: string, options: InstallPluginOptions) => Promise<Outcome>
  readonly onTest: (id: string, options: InstallPluginOptions) => Promise<Outcome>
}): ReactNode {
  const [selectedSlug, setSelectedSlug] = useState<string | null>(initialTemplate?.slug ?? null)
  const [auth, setAuth] = useState<'oauth' | 'apikey' | 'local'>(initialTemplate?.auth ?? 'oauth')
  const [name, setName] = useState(initialTemplate?.slug ?? '')
  const [target, setTarget] = useState(initialTemplate?.target ?? '')
  const [headerKey, setHeaderKey] = useState(initialTemplate?.headerKey ?? '')
  const [headerValue, setHeaderValue] = useState('')
  const [envHint, setEnvHint] = useState<string | undefined>(initialTemplate?.envHint)
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [testState, setTestState] = useState<TestState>({ status: 'idle' })

  const applyTemplate = (tpl: McpConnectorTemplate): void => {
    setSelectedSlug(tpl.slug)
    setAuth(tpl.auth)
    setName(tpl.slug)
    setTarget(tpl.target)
    setHeaderKey(tpl.headerKey ?? '')
    setHeaderValue('')
    setEnvHint(tpl.envHint)
    setSubmitError(null)
    setTestState({ status: 'idle' })
  }

  const buildOptions = (): InstallPluginOptions => {
    const transport = auth === 'local' ? 'stdio' as const : 'streamable-http' as const
    const trimmedKey = headerKey.trim()
    const trimmedVal = headerValue.trim()
    const headers = transport === 'streamable-http' && trimmedKey !== '' && trimmedVal !== ''
      ? { [trimmedKey]: trimmedVal }
      : undefined
    return {
      auth,
      transport,
      target: target.trim(),
      ...(headers === undefined ? {} : { headers }),
    }
  }

  const valid = name.trim() !== '' && target.trim() !== '' && !busy

  const runTest = (): void => {
    const trimmedTarget = target.trim()
    const trimmedName = name.trim()
    if (trimmedName === '' || trimmedTarget === '') return
    if (auth !== 'local' && !/^https?:\/\/\S+/i.test(trimmedTarget)) {
      setTestState({ status: 'error', message: t('connectorTestInvalidUrl') })
      return
    }
    if (auth === 'local' && trimmedTarget.split(/\s+/).filter(Boolean).length === 0) {
      setTestState({ status: 'error', message: t('connectorTestInvalidCmd') })
      return
    }
    setTestState({ status: 'testing' })
    const opts = buildOptions()
    void onTest(`mcp:${trimmedName}`, opts).then((outcome) => {
      if (!outcome.ok) {
        setTestState({ status: 'error', message: t(outcome.key) })
        return
      }
      const val = outcome.value
      if (typeof val === 'object' && val !== null && 'ok' in val && val.ok === true && 'tools' in val && Array.isArray(val.tools)) {
        setTestState({ status: 'ok', message: t('connectorTestOk', { n: val.tools.length }) })
      } else {
        setTestState({ status: 'error', message: t('connectorTestFailed') })
      }
    })
  }

  const submit = (): void => {
    if (!valid) return
    setBusy(true)
    setSubmitError(null)
    void onAdd(`mcp:${name.trim()}`, buildOptions()).then((outcome) => {
      setBusy(false)
      if (outcome.ok) onClose()
      else setSubmitError(t(outcome.key))
    })
  }

  return (
    <Dialog
      title={t('addConnector')}
      size="md"
      closeLabel={t('close')}
      onClose={onClose}
      onSubmit={submit}
      footer={(
        <>
          <Button v="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button v="secondary" disabled={!valid || testState.status === 'testing'} onClick={runTest}>
            {testState.status === 'testing' ? t('testingConnection') : t('testConnection')}
          </Button>
          <Button v="primary" kbd="⌘↵" aria-label={t('connect')} disabled={!valid} onClick={submit}>{t('connect')}</Button>
        </>
      )}
    >
      <div className={css.form}>
        {submitError !== null && <div className={css.banner} data-v="danger" role="alert"><I icon={IconWarningTriangleOutlineRegular} size={14} /><span>{submitError}</span></div>}
        <div className={css.fieldGroup}>
          <div className={css.fieldLabel}>{t('quickTemplates')}</div>
          <div className={css.tplPicker} role="group" aria-label={t('quickTemplates')}>
            {MCP_CONNECTOR_TEMPLATES.map(tpl => (
              <button
                key={tpl.slug}
                type="button"
                className={css.tplChip}
                aria-pressed={selectedSlug === tpl.slug}
                onClick={() => { applyTemplate(tpl) }}
              >
                <SquircleGlyph icon={Plug} brand={tpl.slug} tone={tpl.slug} size="sm" />
                <span>{tpl.name}</span>
              </button>
            ))}
          </div>
        </div>
        <div className={css.fieldGroup}>
          <div className={css.fieldLabel}>{t('connectorAuth')}</div>
          <Segmented variant="light" aria-label={t('connectorAuth')} value={auth} onChange={(next) => { setAuth(next); setTestState({ status: 'idle' }) }} items={[
            { id: 'oauth', label: t('connectorOauth') },
            { id: 'apikey', label: t('connectorApiKey') },
            { id: 'local', label: t('connectorLocal') },
          ]} />
        </div>
        <lab.Field label={t('name')}>
          <lab.Input value={name} onChange={(event) => { setName(event.target.value); setTestState({ status: 'idle' }) }} placeholder={t('connectorNamePlaceholder')} />
        </lab.Field>
        <lab.Field
          label={auth === 'local' ? t('connectorCommand') : t('connectorUrl')}
          {...(envHint !== undefined && auth === 'local' ? { hint: t('connectorEnvHint', { vars: envHint }) } : {})}
        >
          <lab.Input
            value={target}
            onChange={(event) => { setTarget(event.target.value); setTestState({ status: 'idle' }) }}
            placeholder={auth === 'local' ? t('connectorCommandPlaceholder') : t('connectorUrlPlaceholder')}
          />
        </lab.Field>
        {auth !== 'local' && (
          <div className={css.headerFields}>
            <lab.Field label={t('connectorHeaderName')}>
              <lab.Input value={headerKey} onChange={(event) => { setHeaderKey(event.target.value) }} placeholder={t('connectorHeaderNamePlaceholder')} />
            </lab.Field>
            <lab.Field label={t('connectorHeaderValue')}>
              <lab.Input value={headerValue} onChange={(event) => { setHeaderValue(event.target.value) }} placeholder={initialTemplate?.headerPlaceholder ?? t('connectorHeaderValuePlaceholder')} />
            </lab.Field>
          </div>
        )}
        {testState.status === 'ok' && (
          <div className={css.banner} data-v="success" role="status">
            <CheckCircle2 size={14} aria-hidden="true" />
            <span>{testState.message}</span>
          </div>
        )}
        {testState.status === 'error' && (
          <div className={css.banner} data-v="danger" role="alert">
            <I icon={IconWarningTriangleOutlineRegular} size={14} />
            <span>{testState.message}</span>
          </div>
        )}
      </div>
    </Dialog>
  )
}

function ExchangeDialog({
  t, mode, initial, onClose, onImport,
}: {
  readonly t: CustomizeT
  readonly mode: 'export-plugins' | 'import-plugins' | 'export-mcp' | 'import-mcp'
  readonly initial: string
  readonly onClose: () => void
  readonly onImport: (ids: readonly string[]) => Promise<Outcome>
}): ReactNode {
  const isExport = mode === 'export-plugins' || mode === 'export-mcp'
  const [text, setText] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const title = mode === 'export-plugins' ? t('exportPluginSet') : mode === 'import-plugins' ? t('importPluginSet') : mode === 'export-mcp' ? t('exportMcpJson') : t('importMcpJson')
  const parsedIds = (() => {
    if (isExport || text.trim() === '') return null
    try {
      const parsed: unknown = JSON.parse(text)
      if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === 'string')
      if (parsed !== null && typeof parsed === 'object') return Object.keys(parsed)
      return null
    } catch (_error) {
      // Invalid JSON is surfaced inline to the user.
      return null
    }
  })()
  const submit = (): void => {
    if (parsedIds === null || parsedIds.length === 0 || busy) return
    setBusy(true)
    setSubmitError(null)
    void onImport(parsedIds).then((outcome) => {
      setBusy(false)
      if (outcome.ok) onClose()
      else setSubmitError(t(outcome.key))
    })
  }
  return (
    <Dialog title={title} size="md" closeLabel={t('close')} onClose={onClose} {...(isExport ? {} : { onSubmit: submit })}
      footer={<>
        <Button v="ghost" onClick={onClose}>{t('close')}</Button>
        {!isExport && <Button v="primary" kbd="⌘↵" aria-label={t('install')} disabled={parsedIds === null || parsedIds.length === 0 || busy} onClick={submit}>{t('install')}</Button>}
      </>}>
      <div className={css.form}>
        {submitError !== null && <div className={css.banner} data-v="danger" role="alert"><I icon={IconWarningTriangleOutlineRegular} size={14} /><span>{submitError}</span></div>}
        <lab.Field label={t('importJsonLabel')} {...(!isExport && text.trim() !== '' && parsedIds === null ? { error: t('invalidJson') } : {})}>
          <textarea className={css.area} rows={8} readOnly={isExport} value={text} onChange={(event) => { if (!isExport) setText(event.target.value) }} aria-label={t('importJsonLabel')} />
        </lab.Field>
      </div>
    </Dialog>
  )
}

function Confirm({ t, title, lines, confirm, onConfirm, onClose }: { readonly t: CustomizeT; readonly title: string; readonly lines: readonly string[]; readonly confirm: string; readonly onConfirm: () => void; readonly onClose: () => void }): ReactNode {
  return (
    <Dialog title={title} size="sm" closeLabel={t('close')} onClose={onClose}
      footer={<><Button v="ghost" onClick={onClose}>{t('cancel')}</Button><Button v="danger" onClick={onConfirm}>{confirm}</Button></>}>
      <ul className={css.cons}>{lines.map(line => <li key={line}>{line}</li>)}</ul>
    </Dialog>
  )
}

const EMPTY_NAV: CustomizeNavTarget = { seq: 0 }
const EMPTY_SLOTS: ConfigSlotsSnapshot = { itemIds: [], bundleKeys: [], rowKeys: [], activationKeys: [] }

/**
 * Customize hub: unified Installed / Marketplace header, category filter pills, 2-column shelf card grid, curated MCP templates, and direct full detail pages.
 * @param props - copy, reactive hooks, slot renderer, optional marketplace client, and commands.
 * @returns the Customize hub or active full detail page.
 */
export function Customize({ t, useModel, useNav, useConfigSlots, renderSlot, market, getConfigForm, commands }: CustomizeProps): ReactNode {
  const model = useModel(state => state)
  const nav = useNav === undefined ? EMPTY_NAV : useNav(state => state)
  const configSlots = useConfigSlots === undefined ? EMPTY_SLOTS : useConfigSlots(state => state)
  const [view, setView] = useState<HubView>('installed')
  const [category, setCategory] = useState<InstalledFilter>('all')
  const [marketCat, setMarketCat] = useState<MarketFilter>('all')
  const [q, setQ] = useState('')
  const [onlyEnabled, setOnlyEnabled] = useState(false)
  const [skillScope, setSkillScope] = useState<'all' | SkillEntity['scope']>('all')
  const [marketSource, setMarketSource] = useState<'all' | 'official' | 'community'>('all')
  const [hideInstalled, setHideInstalled] = useState(false)
  const [marketEntries, setMarketEntries] = useState<readonly MarketSearchEntry[]>([])
  const [marketState, setMarketState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [page, setPage] = useState<OpenPage | null>(null)
  const [dialog, setDialog] = useState<Dlg | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)

  useEffect(() => {
    if (nav.seq === 0) return
    if (nav.tab === 'marketplace') {
      setView('marketplace')
      setMarketCat('all')
    } else if (nav.tab !== undefined) {
      setView('installed')
      setCategory(nav.tab === 'channels' ? 'feeds' : nav.tab)
    }
    setPage(nav.bundle !== undefined ? { kind: 'plugin', id: nav.bundle } : null)
  }, [nav.seq, nav.tab, nav.bundle])

  useEffect(() => {
    if (view !== 'marketplace' || market === undefined) {
      if (market === undefined) {
        setMarketEntries([])
        setMarketState('idle')
      }
      return
    }
    let cancelled = false
    setMarketState('loading')
    void market.search(q).then((entries) => {
      if (cancelled) return
      setMarketEntries(entries)
      setMarketState('idle')
    }, () => {
      if (cancelled) return
      setMarketEntries([])
      setMarketState('error')
    })
    return () => { cancelled = true }
  }, [view, market, q])

  const report = (outcome: Outcome, done: string): Outcome => {
    if (outcome.ok) setNotice({ text: done, tone: 'success', undo: outcome.undo })
    else setNotice({ text: t(outcome.key), tone: 'danger' })
    return outcome
  }
  const run = (work: Promise<Outcome>, done: string): Promise<Outcome> => work.then(outcome => report(outcome, done))
  const enable = (id: string, on: boolean): void => { void run(commands.setEnabled(id, on), on ? t('enabled') : t('disabled')) }
  const install = (id: string, options?: InstallPluginOptions): Promise<Outcome> =>
    run(options === undefined ? commands.install(id) : commands.install(id, options), t('installed'))
  const reauth = (id: string): void => { void run(commands.reauth(id), t('connected')) }
  const setAccess = (agentId: string, pluginId: string, level: PluginAccessLevel): void => {
    void run(commands.setAccess(agentId, pluginId, level), t('accessUpdated'))
  }
  const testConnector = (id: string): void => {
    void commands.testConnector(id).then((outcome) => {
      if (!outcome.ok) { setNotice({ text: t(outcome.key), tone: 'danger' }); return }
      const val = outcome.value
      if (typeof val === 'object' && val !== null && 'ok' in val && val.ok === true && 'tools' in val && Array.isArray(val.tools)) {
        setNotice({ text: t('connectorTestOk', { n: val.tools.length }), tone: 'success' })
      } else {
        setNotice({ text: t('connectorTestFailed'), tone: 'danger' })
      }
    })
  }

  const visiblePlugins = model.plugins.filter(item => item.installed && item.group !== 'runtime' && !isDedicatedFeedItem(item))
  const hasFeedSlot = renderSlot !== undefined && configSlots.itemIds.includes('feed')
  const totalAttention = visiblePlugins.filter(needsAttention).length + model.connectors.filter(needsAttention).length

  const connectedBrands = useMemo(() => {
    const set = new Set<string>()
    for (const conn of model.connectors) {
      if (!conn.installed) continue
      const brand = matchConnectorBrand(conn.id) ?? matchConnectorBrand(conn.name)
      if (brand !== undefined) set.add(brand)
    }
    return set
  }, [model.connectors])

  const filteredPlugins = visiblePlugins.filter((item) => {
    const copy = localizedPluginCopy(item, t)
    if (!matches(q, copy.name, copy.desc, item.name, item.desc, item.pkg)) return false
    if (onlyEnabled && !item.on) return false
    return true
  })

  const filteredConnectors = model.connectors.filter((item) => {
    if (!matches(q, item.name, item.desc)) return false
    if (onlyEnabled && (!item.installed || !item.on)) return false
    return true
  })

  const filteredSkills = model.skills.filter((skill) => {
    if (category === 'skills' && skillScope !== 'all' && skill.scope !== skillScope) return false
    if (onlyEnabled && !skill.on) return false
    return matches(q, skill.name[1], skill.desc[1], skill.name[0], skill.desc[0])
  })

  const availableTemplates = MCP_CONNECTOR_TEMPLATES.filter(tpl =>
    !connectedBrands.has(tpl.slug) && matches(q, tpl.name, tpl.slug, t(tpl.descKey)),
  )

  // Marketplace data: installable bundles + remote entries + curated MCP templates.
  const marketBundles = model.plugins.filter(item => item.group === 'bundle')
  const knownBundleIds = new Set<string>(marketBundles.flatMap(item => item.pkg !== undefined && item.pkg !== '' ? [item.id, item.pkg] : [item.id]))
  const shownBundles = marketBundles.filter((item) => {
    const copy = localizedPluginCopy(item, t)
    return matches(q, copy.name, copy.desc, item.name, item.desc, item.pkg)
      && !(hideInstalled && item.installed)
      && (marketSource === 'all' || (marketSource === 'official') === (item.tier !== 'workspace'))
  })
  const shownRemoteMarket = marketEntries.filter(entry =>
    !knownBundleIds.has(entry.id)
    && !(hideInstalled && entry.installed)
    && (marketSource === 'all' || (marketSource === 'official') === entry.official),
  )
  const shownMarketTemplates = MCP_CONNECTOR_TEMPLATES.filter((tpl) => {
    const isConnected = connectedBrands.has(tpl.slug)
    return matches(q, tpl.name, tpl.slug, t(tpl.descKey))
      && !(hideInstalled && isConnected)
      && marketSource !== 'community'
  })

  const addMenuItems = [
    { id: 'add-connector', label: t('addMcpConnector'), icon: Plug, onSelect: () => { setDialog({ kind: 'addConnector' }) } },
    { id: 'add-skill', label: t('addSkillAction'), icon: Sparkles, onSelect: () => { setDialog({ kind: 'skill' }) } },
    { id: 'install-plugin', label: t('installPluginAction'), icon: Download, onSelect: () => { setDialog({ kind: 'source' }) } },
  ]

  const moreItems = [
    { id: 'export-plugins', label: t('exportPluginSet'), icon: Download, onSelect: () => { setDialog({ kind: 'exchange', mode: 'export-plugins', initial: JSON.stringify(visiblePlugins.filter(p => p.tier !== 'core').map(p => p.id), null, 2) }) } },
    { id: 'import-plugins', label: t('importPluginSet'), icon: Upload, onSelect: () => { setDialog({ kind: 'exchange', mode: 'import-plugins', initial: '' }) } },
    { id: 'export-mcp', label: t('exportMcpJson'), icon: Download, onSelect: () => { setDialog({ kind: 'exchange', mode: 'export-mcp', initial: JSON.stringify(Object.fromEntries(model.connectors.filter(c => c.installed).map(c => [c.id, { enabled: c.on }])), null, 2) }) } },
    { id: 'import-mcp', label: t('importMcpJson'), icon: Upload, onSelect: () => { setDialog({ kind: 'exchange', mode: 'import-mcp', initial: '' }) } },
  ]

  const headerActions = (
    <div className={css.headActions}>
      {totalAttention > 0 && <Badge v="warning">{t('pendingRequests', { n: totalAttention })}</Badge>}
      <Segmented
        variant="light"
        aria-label={t('customize')}
        value={view}
        onChange={(next) => { setView(next); setOnlyEnabled(false) }}
        items={[
          { id: 'installed', label: t('viewInstalled') },
          { id: 'marketplace', label: t('viewMarketplace') },
        ]}
      />
      <Menu
        trigger={triggerProps => (
          <Button {...triggerProps} v="primary" size="sm" icon={Plus}>
            <span>{t('addAction')}</span>
            <ChevronDown size={13} aria-hidden="true" />
          </Button>
        )}
        items={addMenuItems}
      />
      <Menu
        trigger={triggerProps => <Button {...triggerProps} v="ghost" size="sm" icon={MoreHorizontal} aria-label={t('moreActions')} />}
        items={moreItems}
      />
    </div>
  )

  const resolvedPluginPageItem = page?.kind === 'plugin'
    ? [...model.plugins, ...model.connectors].find(item => item.id === page.id)
      ?? (page.template !== undefined ? templateToPluginEntity(page.template, t) : undefined)
      ?? (page.marketEntry !== undefined ? marketEntryToEntity(page.marketEntry, t) : undefined)
    : undefined

  const resolvedSkillPageItem = page?.kind === 'skill'
    ? model.skills.find(skill => skill.id === page.id)
    : undefined

  const renderInstalledBody = (): ReactNode => {
    if (category === 'feeds') {
      return <FeedsSection t={t} configSlots={configSlots} renderSlot={renderSlot} getConfigForm={getConfigForm} searchQuery={q} />
    }
    if (category === 'plugins') {
      if (filteredPlugins.length === 0) {
        return <EmptyState icon={IconSearchOutlineRegular} title={q === '' ? t('noPluginsInThisView') : t('noPluginsMatch', { q })} desc={t('tryAnotherKeywordOrLook')} />
      }
      return (
        <div className={css.shelfGrid}>
          {filteredPlugins.map(item => (
            <PluginShelfCard
              key={item.id}
              t={t}
              item={item}
              onOpen={() => { setPage({ kind: 'plugin', id: item.id }) }}
              onEnable={enable}
              onInstall={(id) => { void install(id) }}
            />
          ))}
        </div>
      )
    }
    if (category === 'connectors') {
      return (
        <>
          {filteredConnectors.length === 0 && availableTemplates.length === 0 ? (
            <EmptyState
              icon={q === '' ? IconPlusOutlineRegular : IconSearchOutlineRegular}
              title={q === '' ? t('noConnectorsYet') : t('noConnectorsMatch', { q })}
              desc={q === '' ? t('connectGithubLinearAndOther') : t('tryAnotherKeywordOrAdd')}
            />
          ) : (
            <>
              {filteredConnectors.length > 0 && (
                <section>
                  <GroupHead label={t('connectedApps')} n={filteredConnectors.length} />
                  <div className={css.shelfGrid}>
                    {filteredConnectors.map(item => (
                      <ConnectorShelfCard
                        key={item.id}
                        t={t}
                        item={item}
                        onOpen={() => { setPage({ kind: 'plugin', id: item.id }) }}
                        onEnable={enable}
                        onInstall={(id) => { void install(id) }}
                        onReauth={reauth}
                      />
                    ))}
                  </div>
                </section>
              )}
              {availableTemplates.length > 0 && (
                <section>
                  <GroupHead label={t('recommendedTemplates')} n={availableTemplates.length} />
                  <div className={css.shelfGrid}>
                    {availableTemplates.map(tpl => (
                      <TemplateConnectorCard
                        key={tpl.slug}
                        t={t}
                        tpl={tpl}
                        connected={false}
                        onOpen={() => { setPage({ kind: 'plugin', id: tpl.id, template: tpl }) }}
                        onConnect={() => { setDialog({ kind: 'addConnector', template: tpl }) }}
                      />
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
          <HttpAllowlistSection t={t} getConfigForm={getConfigForm} onSaved={() => { setNotice({ text: t('httpAllowlistSaved'), tone: 'success' }) }} />
        </>
      )
    }
    if (category === 'skills') {
      if (model.skills.length === 0) {
        return <EmptyState icon={IconChecklistOutlineRegular} title={t('noSkillsYet')} desc={t('aSkillIsAWritten')} />
      }
      return (
        <>
          <div className={css.scope}>
            <Segmented variant="light" value={skillScope} onChange={setSkillScope} items={[
              { id: 'all', label: t('all') },
              { id: 'space', label: t('space') },
              { id: 'personal', label: t('personal') },
              { id: 'plugin', label: t('plugin') },
            ]} />
          </div>
          {filteredSkills.length === 0 ? (
            <EmptyState icon={IconSearchOutlineRegular} title={t('noSkillsMatch', { q })} desc={t('tryAnotherKeywordOrCreate')} action={<Button onClick={() => { setDialog({ kind: 'skill' }) }}>{t('newSkill')}</Button>} />
          ) : (
            <div className={css.shelfGrid}>
              {filteredSkills.map(skill => (
                <SkillShelfCard
                  key={skill.id}
                  t={t}
                  skill={skill}
                  onOpen={() => { setPage({ kind: 'skill', id: skill.id }) }}
                  onToggle={(id, on) => { void run(commands.setSkillOn(id, on), on ? t('enabled') : t('disabled')) }}
                />
              ))}
            </div>
          )}
        </>
      )
    }

    // Unified All view: Plugins + Connectors + Skills + Feeds card (if mounted)
    const showFeedsCard = hasFeedSlot && matches(q, t('filterFeeds'), t('feedsSummaryDesc'))
    const nothing = filteredPlugins.length === 0 && filteredConnectors.length === 0 && filteredSkills.length === 0 && !showFeedsCard
    if (nothing) {
      return <EmptyState icon={IconSearchOutlineRegular} title={q === '' ? t('noItemsInView') : t('noItemsMatch', { q })} desc={t('tryAnotherKeywordOrLook')} />
    }
    return (
      <>
        {filteredPlugins.length > 0 && (
          <section>
            <GroupHead label={t('filterPlugins')} n={filteredPlugins.length} />
            <div className={css.shelfGrid}>
              {filteredPlugins.map(item => (
                <PluginShelfCard
                  key={item.id}
                  t={t}
                  item={item}
                  onOpen={() => { setPage({ kind: 'plugin', id: item.id }) }}
                  onEnable={enable}
                  onInstall={(id) => { void install(id) }}
                />
              ))}
            </div>
          </section>
        )}
        {filteredConnectors.length > 0 && (
          <section>
            <GroupHead label={t('filterConnectors')} n={filteredConnectors.length} />
            <div className={css.shelfGrid}>
              {filteredConnectors.map(item => (
                <ConnectorShelfCard
                  key={item.id}
                  t={t}
                  item={item}
                  onOpen={() => { setPage({ kind: 'plugin', id: item.id }) }}
                  onEnable={enable}
                  onInstall={(id) => { void install(id) }}
                  onReauth={reauth}
                />
              ))}
            </div>
          </section>
        )}
        {filteredSkills.length > 0 && (
          <section>
            <GroupHead label={t('filterSkills')} n={filteredSkills.length} />
            <div className={css.shelfGrid}>
              {filteredSkills.map(skill => (
                <SkillShelfCard
                  key={skill.id}
                  t={t}
                  skill={skill}
                  onOpen={() => { setPage({ kind: 'skill', id: skill.id }) }}
                  onToggle={(id, on) => { void run(commands.setSkillOn(id, on), on ? t('enabled') : t('disabled')) }}
                />
              ))}
            </div>
          </section>
        )}
        {showFeedsCard && (
          <section>
            <GroupHead label={t('filterFeeds')} n={1} />
            <div className={css.shelfGrid}>
              <div className={css.shelfCard}>
                <button type="button" className={css.shelfHit} aria-label={t('filterFeeds')} onClick={() => { setCategory('feeds') }}>
                  <SquircleGlyph icon={Rss} tone="feed" size="md" />
                  <span className={css.shelfBody}>
                    <span className={css.shelfTop}><span className={css.shelfTitle}>{t('channelsFeeds')}</span></span>
                    <span className={css.cardDs}>{t('feedsSummaryDesc')}</span>
                  </span>
                </button>
                <div className={css.shelfFooter}>
                  <span className={css.shelfPills}><Badge v="outline">{t('builtIn')}</Badge></span>
                  <div className={css.shelfAct}>
                    <Button size="sm" onClick={() => { setCategory('feeds') }}>{t('openFeeds')}</Button>
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}
      </>
    )
  }

  const renderMarketplaceBody = (): ReactNode => {
    const showPlugins = marketCat === 'all' || marketCat === 'plugins'
    const showConnectors = marketCat === 'all' || marketCat === 'connectors'
    const pluginCount = showPlugins ? shownBundles.length + shownRemoteMarket.length : 0
    const connectorCount = showConnectors ? shownMarketTemplates.length : 0
    const total = pluginCount + connectorCount
    return (
      <>
        <div className={css.filters} role="group" aria-label={t('filters')}>
          <Segmented
            variant="light"
            value={marketSource}
            onChange={setMarketSource}
            items={[
              { id: 'all', label: t('allSources') },
              { id: 'official', label: t('official') },
              { id: 'community', label: t('community') },
            ]}
          />
          <Chip on={hideInstalled} onClick={() => { setHideInstalled(v => !v) }}>{t('hideInstalled')}</Chip>
        </div>
        {marketState === 'loading' && <div className={css.caption} role="status">{t('marketLoading')}</div>}
        {marketState === 'error' && <div className={css.banner} data-v="warning" role="status">{t('marketError')}</div>}
        {total === 0 ? (
          <EmptyState icon={IconSearchOutlineRegular} title={t('noMatches')} desc={t('loosenTheFiltersOrInstall')} />
        ) : (
          <>
            {showPlugins && pluginCount > 0 && (
              <section>
                <GroupHead label={t('filterPlugins')} n={pluginCount} />
                <div className={css.shelfGrid}>
                  {shownBundles.map((item) => {
                    const copy = localizedPluginCopy(item, t)
                    return (
                      <div className={css.shelfCard} key={item.id}>
                        <button type="button" className={css.shelfHit} aria-label={copy.name} onClick={() => { setPage({ kind: 'plugin', id: item.id }) }}>
                          <SquircleGlyph icon={pluginIcon(item)} src={item.icon} brand={connectorBrandOf(item)} tone={iconToneOf(item)} size="md" />
                          <span className={css.shelfBody}>
                            <span className={css.shelfTop}><span className={`${css.shelfTitle} ${css.trunc}`}>{copy.name}</span></span>
                            <span className={css.cardDs}>{copy.desc}</span>
                          </span>
                        </button>
                        <div className={css.shelfFooter}>
                          <span className={css.shelfPills}>
                            <Badge v={item.tier === 'official' ? 'accent' : 'outline'}>{item.tier === 'workspace' ? t('community') : t('official')}</Badge>
                            {item.category !== undefined && <Badge v="outline">{t(CATEGORY_KEYS[item.category])}</Badge>}
                            {item.exp === true && <Badge v="info">{t('experimental')}</Badge>}
                          </span>
                          <div className={css.shelfAct}>
                            {item.installed
                              ? <span className={css.state} data-v="muted">{t('installed')}</span>
                              : <Button size="sm" icon={IconDownloadOutlineRegular} onClick={() => { void install(item.id) }}>{t('install')}</Button>}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                  {shownRemoteMarket.map((entry) => {
                    const copy = marketCopy(entry, t)
                    return (
                      <div className={css.shelfCard} key={`market:${entry.id}`}>
                        <button type="button" className={css.shelfHit} aria-label={copy.name} onClick={() => { setPage({ kind: 'plugin', id: entry.id, marketEntry: entry }) }}>
                          <SquircleGlyph icon={pluginIcon({ id: entry.id, kind: 'plugin', pkg: entry.id })} tone={entry.official ? 'brand' : 'devtools'} size="md" />
                          <span className={css.shelfBody}>
                            <span className={css.shelfTop}><span className={`${css.shelfTitle} ${css.trunc}`}>{copy.name}</span></span>
                            <span className={css.cardDs}>{copy.desc}</span>
                          </span>
                        </button>
                        <div className={css.shelfFooter}>
                          <span className={css.shelfPills}>
                            <Badge v={entry.official ? 'accent' : 'outline'}>{entry.official ? t('official') : t('community')}</Badge>
                            <Badge v="outline">{entry.indexTitle ?? t('marketRegistry')}</Badge>
                            {entry.version !== undefined && <span className={`${css.tnum} ${css.caption}`}>{entry.version}</span>}
                          </span>
                          <div className={css.shelfAct}>
                            {entry.installed
                              ? <span className={css.state} data-v="muted">{t('installed')}</span>
                              : <Button size="sm" icon={IconDownloadOutlineRegular} onClick={() => { void install(entry.id, entry.spec === undefined ? undefined : { spec: entry.spec }) }}>{t('install')}</Button>}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </section>
            )}
            {showConnectors && connectorCount > 0 && (
              <section>
                <GroupHead label={t('recommendedTemplates')} n={connectorCount} />
                <div className={css.shelfGrid}>
                  {shownMarketTemplates.map(tpl => (
                    <TemplateConnectorCard
                      key={tpl.slug}
                      t={t}
                      tpl={tpl}
                      connected={connectedBrands.has(tpl.slug)}
                      onOpen={() => { setPage({ kind: 'plugin', id: tpl.id, template: tpl }) }}
                      onConnect={() => { setDialog({ kind: 'addConnector', template: tpl }) }}
                    />
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </>
    )
  }

  let body: ReactNode
  if (model.status === 'error') {
    body = <ErrorState title={t('couldNotLoadCustomize')} desc={t('theConnectionToTheWorkspace')} retryLabel={t('retry')} onRetry={() => { commands.reload() }} />
  } else if (model.status === 'loading') {
    body = <ShelfSkeleton label={t('loading')} />
  } else if (view === 'marketplace') {
    body = renderMarketplaceBody()
  } else {
    body = renderInstalledBody()
  }

  const installedPills: readonly { readonly id: InstalledFilter; readonly label: string; readonly count?: number }[] = [
    { id: 'all', label: t('filterAll') },
    { id: 'plugins', label: t('filterPlugins'), count: visiblePlugins.length },
    { id: 'connectors', label: t('filterConnectors'), count: model.connectors.length },
    { id: 'skills', label: t('filterSkills'), count: model.skills.length },
    { id: 'feeds', label: t('filterFeeds') },
  ]

  const marketPills: readonly { readonly id: MarketFilter; readonly label: string }[] = [
    { id: 'all', label: t('filterAll') },
    { id: 'plugins', label: t('filterPlugins') },
    { id: 'connectors', label: t('filterConnectors') },
  ]

  return (
    <div className={css.cz}>
      {page?.kind === 'plugin' && (
        <PluginPage
          t={t}
          model={model}
          item={resolvedPluginPageItem}
          backLabel={t('backToCustomize')}
          onBack={() => { setPage(null) }}
          onEnable={enable}
          onInstall={(id) => {
            if (page.template !== undefined) {
              setDialog({ kind: 'addConnector', template: page.template })
              return
            }
            if (page.marketEntry !== undefined) {
              void install(id, page.marketEntry.spec === undefined ? undefined : { spec: page.marketEntry.spec })
              return
            }
            void install(id)
          }}
          onRemove={(item) => { setDialog({ kind: 'remove', item }) }}
          onReauth={reauth}
          onTestConnector={testConnector}
          onSetAccess={setAccess}
          renderSlot={renderSlot}
          configSlots={configSlots}
          getConfigForm={getConfigForm}
        />
      )}
      {page?.kind === 'skill' && (
        <SkillDetailPage
          t={t}
          model={model}
          skill={resolvedSkillPageItem}
          backLabel={t('backToCustomize')}
          onBack={() => { setPage(null) }}
          onToggle={(id, on) => { void run(commands.setSkillOn(id, on), on ? t('enabled') : t('disabled')) }}
          onEdit={(skill) => { setDialog({ kind: 'skill', skill }) }}
          onDelete={(skill) => { setDialog({ kind: 'delete', skill }) }}
        />
      )}
      {page === null && (
        <div className={css.main} data-page-scroll="" role="region" aria-label={t('customize')}>
          <PageFrame width="wide" className={css.in} style={{ boxSizing: 'border-box' }}>
            <PageHeader title={t('customize')} desc={t('managePluginsConnectedAppsAnd')} actions={headerActions} />
            {!model.online && <div className={css.banner} data-v="warning" role="status">{t('youAreOfflineChangesSync')}</div>}
            <div className={css.toolbar}>
              {!(view === 'installed' && category === 'feeds') && (
                <div className={css.input}>
                  <I icon={IconSearchOutlineRegular} />
                  <input
                    aria-label={t('search')}
                    placeholder={t('searchCustomize')}
                    value={q}
                    onChange={(event) => { setQ(event.target.value) }}
                  />
                  {q !== '' && (
                    <button type="button" className={css.clear} aria-label={t('clearSearch')} onClick={() => { setQ('') }}>
                      <I icon={IconCloseOutlineRegular} size={14} />
                    </button>
                  )}
                </div>
              )}
              <div className={css.filterPills} role="group" aria-label={t('filters')}>
                {view === 'installed' ? installedPills.map(pill => (
                  <Chip key={pill.id} on={category === pill.id} onClick={() => { setCategory(pill.id) }}>
                    {pill.count === undefined ? pill.label : `${pill.label} · ${pill.count}`}
                  </Chip>
                )) : marketPills.map(pill => (
                  <Chip key={pill.id} on={marketCat === pill.id} onClick={() => { setMarketCat(pill.id) }}>
                    {pill.label}
                  </Chip>
                ))}
              </div>
              {view === 'installed' && category !== 'feeds' && (
                <Chip on={onlyEnabled} onClick={() => { setOnlyEnabled(v => !v) }}>{t('enabled')}</Chip>
              )}
            </div>
            {body}
          </PageFrame>
        </div>
      )}
      {dialog?.kind === 'skill' && (
        <SkillEditor
          t={t}
          model={model}
          skill={dialog.skill}
          onClose={() => { setDialog(null) }}
          onSave={draft => run(commands.saveSkill(draft, dialog.skill), dialog.skill === undefined ? t('skillCreated') : t('skillSaved'))}
        />
      )}
      {dialog?.kind === 'source' && (
        <SourceDialog
          t={t}
          onClose={() => { setDialog(null) }}
          onInstall={spec => install(spec, { spec })}
        />
      )}
      {dialog?.kind === 'addConnector' && (
        <AddConnectorDialog
          t={t}
          initialTemplate={dialog.template}
          onClose={() => { setDialog(null) }}
          onAdd={(id, options) => install(id, options)}
          onTest={(id, options) => commands.testConnector(id, options)}
        />
      )}
      {dialog?.kind === 'exchange' && (
        <ExchangeDialog
          t={t}
          mode={dialog.mode}
          initial={dialog.initial}
          onClose={() => { setDialog(null) }}
          onImport={async (ids) => {
            let last: Outcome = { ok: true, value: null }
            for (const id of ids) {
              last = await install(id)
              if (!last.ok) return last
            }
            return last
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <Confirm
          t={t}
          title={t('deleteSkill', { name: dialog.skill.name[1] })}
          confirm={t('delete')}
          lines={[
            ...dialog.skill.agents.length > 0 ? [t('canNoLongerLoadIt', { names: dialog.skill.agents.map(id => model.agents.find(agent => agent.id === id)?.name ?? id).join(t('list.sep')) })] : [],
            t('runningSessionsOnlyNoticeOn'),
          ]}
          onClose={() => { setDialog(null) }}
          onConfirm={() => {
            const { skill } = dialog
            setDialog(null)
            setPage(null)
            void run(commands.deleteSkill(skill.id), t('skillDeleted'))
          }}
        />
      )}
      {dialog?.kind === 'remove' && (
        <Confirm
          t={t}
          title={t('remove', { name: localizedPluginCopy(dialog.item, t).name })}
          confirm={t('removeAction')}
          lines={[
            t('callsInFlightFinishFirst'),
            ...dialog.item.agents !== undefined && dialog.item.agents.length > 0 ? [t('loseItsTools', { names: dialog.item.agents.map(id => model.agents.find(agent => agent.id === id)?.name ?? id).join(t('list.sep')) })] : [],
          ]}
          onClose={() => { setDialog(null) }}
          onConfirm={() => {
            const { item } = dialog
            setDialog(null)
            setPage(null)
            void run(commands.remove(item.id), t('removed'))
          }}
        />
      )}
      {notice !== null && (
        <Toast
          text={notice.text}
          {...notice.tone === 'danger' ? { icon: <I icon={IconWarningTriangleOutlineRegular} size={14} />, holdMs: 5000 } : { tone: 'success' as const }}
          {...notice.undo === undefined ? {} : { actions: [{ label: t('undo'), onClick: () => { void notice.undo?.().then((outcome) => { report(outcome, t('undone')) }) } }] }}
          onDone={clearNotice(setNotice)}
        />
      )}
    </div>
  )
}

function clearNotice(setNotice: (next: Notice | null) => void): () => void {
  return () => { setNotice(null) }
}
