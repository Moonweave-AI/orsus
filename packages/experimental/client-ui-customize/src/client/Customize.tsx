/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Customize page: plugins, discovery, connectors, and skills over the plugin, skill, and person kinds. */
import { useMemo, useState, type ReactNode } from 'react'
import {
  Dialog, IconChecklistOutlineRegular, IconSparkleRegular, IconCloseOutlineRegular, IconDownloadOutlineRegular, IconEditOutlineRegular, IconLinkOutlineRegular,
  IconPlusOutlineRegular, IconPluginPinwheelOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular, IconTrashOutlineRegular,
  IconWarningTriangleOutlineRegular, Toast, lab,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/dsh-client-ui-slots'
import type { AutomationItem, CustomizeController, CustomizeModel, Outcome } from './controller.ts'
import type { CustomizeT } from './locales.ts'
import type { PluginEntity, SkillEntity } from './types.ts'
import { AutomationEditor, AutomationPeek, AutomationsTab } from './Automations.tsx'
import { PluginPage } from './PluginPage.tsx'
import css from './Customize.module.css'

const { Avatar, Badge, Button, Chip, EmptyState, ErrorState, I, PageFrame, PageHeader, PeekFrame, Segmented, Skeleton, StatusChip, Switch, Tabs } = lab

/** Services the registration injects. */
export interface CustomizeInjected {
  readonly commands: CustomizeController
}

/** Props of the page; `useModel` is bound by the renderer from the `model` source of the `hooks` compartment. */
export interface CustomizeProps extends CustomizeInjected {
  readonly t: CustomizeT
  readonly useModel: SnapshotSelectorHook<CustomizeModel>
}

type Tab = 'plugins' | 'discover' | 'connectors' | 'skills' | 'automations'
type Filter = 'all' | 'on' | 'attn'
type Notice = { readonly text: string; readonly undo?: (() => Promise<Outcome>) | undefined }

const tierOrder = ['core', 'official', 'workspace'] as const
const matches = (query: string, ...texts: readonly string[]): boolean => query === '' || texts.some(text => text.toLowerCase().includes(query.toLowerCase()))
const needsAttention = (item: PluginEntity): boolean => item.conn === 'error' || item.conn === 'signin'

function Glyph({ icon, large }: { readonly icon: typeof IconPluginPinwheelOutlineRegular; readonly large?: boolean }): ReactNode {
  return <span className={css.glyph} data-size={large === true ? 'lg' : undefined}><I icon={icon} size={large === true ? 20 : 16} /></span>
}

function Rows({ label }: { readonly label: string }): ReactNode {
  return (
    <div className={css.skeleton} aria-busy="true" aria-label={label}>
      {[0, 1, 2, 3, 4, 5].map(row => (
        <div key={row} className={css.sk}><Skeleton h={28} w={28} r={8} /><div className={css.skText}><Skeleton h={12} w={140 + (row % 3) * 30} /><Skeleton h={10} w={260 + (row % 2) * 60} /></div></div>
      ))}
    </div>
  )
}

function GroupHead({ label, n }: { readonly label: string; readonly n: number }): ReactNode {
  return <div className={css.gh}><span>{label}</span><span className={css.n}>{n}</span></div>
}

interface TabProps {
  readonly t: CustomizeT
  readonly model: CustomizeModel
  readonly q: string
  readonly filter: Filter
  readonly sel: string
  readonly onOpen: (id: string) => void
  readonly onEnable: (id: string, on: boolean) => void
  readonly onInstall: (id: string) => void
  readonly onReauth: (id: string) => void
}

function PluginRow({ t, item, sel, onOpen, onEnable }: Pick<TabProps, 't' | 'onOpen' | 'onEnable'> & { readonly item: PluginEntity; readonly sel: boolean }): ReactNode {
  const locked = item.tier === 'core'
  return (
    <div className={css.row} data-sel={sel}>
      <button type="button" className={css.open} aria-label={item.name} aria-expanded={sel} onClick={() => { onOpen(item.id) }}>
        <Glyph icon={IconPluginPinwheelOutlineRegular} />
        <span className={css.txt}>
          <span className={css.nm}><span className={css.trunc}>{item.name}</span>{item.tier === 'workspace' && <Badge v="outline">{t('space')}</Badge>}</span>
          <span className={`${css.ds} ${css.trunc}`}>{item.desc}</span>
        </span>
      </button>
      <div className={css.trail}>
        {locked ? <span className={css.always}><StatusChip tone="on">{t('alwaysOn')}</StatusChip></span>
          : <Switch label={t('enable', { name: item.name })} checked={item.on} onChange={(on) => { onEnable(item.id, on) }} />}
      </div>
    </div>
  )
}

function PluginsTab(props: TabProps): ReactNode {
  const { t, model, q, filter, sel, onOpen, onEnable } = props
  const installed = model.plugins.filter(item => item.installed && matches(q, item.name) && (filter !== 'on' || item.on) && filter !== 'attn')
  const groups = tierOrder.map(tier => ({ tier, items: installed.filter(item => item.tier === tier) })).filter(group => group.items.length > 0)
  const names = { core: t('coreCapabilities'), official: t('officialExtensions'), workspace: t('spacePlugins') }
  if (installed.length === 0) return <EmptyState icon={IconSearchOutlineRegular} title={q === '' ? t('noPluginsInThisView') : t('noPluginsMatch', { q })} desc={t('tryAnotherKeywordOrLook')} />
  return <>{groups.map(group => (
    <section key={group.tier}><GroupHead label={names[group.tier]} n={group.items.length} />
      <div className={css.list}>{group.items.map(item => <PluginRow key={item.id} t={t} item={item} sel={sel === item.id} onOpen={onOpen} onEnable={onEnable} />)}</div></section>
  ))}</>
}

function DiscoverTab({ t, model, q, onOpen, onInstall }: TabProps): ReactNode {
  const [hide, setHide] = useState(false)
  const [source, setSource] = useState<'all' | 'official' | 'community'>('all')
  const all = [...model.plugins, ...model.connectors.filter(item => !item.installed)]
  const shown = all.filter(item => matches(q, item.name, item.desc) && !(hide && item.installed) && (source === 'all' || (source === 'official') === (item.tier !== 'workspace')))
  return (
    <>
      <div className={css.filters} role="group" aria-label={t('filters')}>
        <Segmented variant="light" value={source} onChange={setSource} items={[{ id: 'all', label: t('allSources') }, { id: 'official', label: t('official') }, { id: 'community', label: t('community') }]} />
        <Chip on={hide} onClick={() => { setHide(!hide) }}>{t('hideInstalled')}</Chip>
      </div>
      <GroupHead label={t('all')} n={shown.length} />
      {shown.length === 0 ? <EmptyState icon={IconSearchOutlineRegular} title={t('noMatches')} desc={t('loosenTheFiltersOrInstall')} /> : (
        <div className={css.two}>{shown.map(item => (
          <div className={css.card} key={item.id}>
            <Glyph icon={item.kind === 'connector' ? IconLinkOutlineRegular : IconPluginPinwheelOutlineRegular} />
            <div className={css.txt}>
              <button type="button" className={css.cname} onClick={() => { onOpen(item.id) }}><span className={css.trunc}>{item.name}</span></button>
              <div className={css.badges}><Badge v={item.tier === 'official' || item.tier === 'core' ? 'accent' : 'outline'}>{item.tier === 'workspace' ? t('community') : t('official')}</Badge><Badge v="outline">{item.kind === 'plugin' ? t('plugin') : t('connector')}</Badge></div>
              <div className={css.cardDs}>{item.desc}</div>
            </div>
            <div className={css.act}>
              {item.installed ? <span className={css.state} data-v="muted">{t('installed')}</span> : <Button size="sm" icon={IconDownloadOutlineRegular} onClick={() => { onInstall(item.id) }}>{t('install')}</Button>}
            </div>
          </div>
        ))}</div>
      )}
    </>
  )
}

function ConnectorsTab({ t, model, q, filter, sel, onOpen, onEnable, onInstall, onReauth }: TabProps): ReactNode {
  const list = model.connectors.filter(item => matches(q, item.name) && (filter !== 'on' || item.on) && (filter !== 'attn' || needsAttention(item)))
  if (model.connectors.length === 0) return <EmptyState icon={IconPlusOutlineRegular} title={t('noConnectorsYet')} desc={t('connectGithubLinearAndOther')} />
  if (list.length === 0) return <EmptyState icon={IconSearchOutlineRegular} title={q === '' ? t('noConnectorsInThisView') : t('noConnectorsMatch', { q })} desc={t('tryAnotherKeywordOrAdd')} />
  const row = (item: PluginEntity): ReactNode => {
    const off = !item.installed || !item.on
    return (
      <div className={css.row} key={item.id} data-sel={sel === item.id}>
        <button type="button" className={css.open} aria-label={item.name} aria-expanded={sel === item.id} onClick={() => { onOpen(item.id) }}>
          <Glyph icon={IconLinkOutlineRegular} />
          <span className={css.txt}>
            <span className={css.nm}><span className={css.trunc}>{item.name}</span></span>
            {!off && needsAttention(item) ? <span className={css.rs} data-v={item.conn === 'error' ? 'danger' : undefined}><I icon={IconWarningTriangleOutlineRegular} size={12} /><span className={css.trunc}>{item.connNote ?? t('needsSignIn')}</span></span> : <span className={`${css.ds} ${css.trunc}`}>{item.desc}</span>}
          </span>
        </button>
        <div className={css.trail}>
          {item.agents !== undefined && item.agents.length > 0 && !off && <span className={css.avstack}>{item.agents.map(id => <Avatar key={id} kind="agent" name={model.agents.find(agent => agent.id === id)?.name ?? id} size={20} />)}</span>}
          {!off && item.conn === 'ok' && <span className={css.state} data-v="success"><span className={css.dot} data-v="success" />{t('connected')}</span>}
          {!off && item.conn === 'signin' && <Button size="sm" onClick={() => { onReauth(item.id) }}>{t('reauthorize')}</Button>}
          {!off && item.conn === 'error' && <Button size="sm" icon={IconRefreshOutlineRegular} onClick={() => { onReauth(item.id) }}>{t('retry')}</Button>}
          {off && <Button size="sm" onClick={() => { if (item.installed) onEnable(item.id, true); else onInstall(item.id) }}>{t('connect')}</Button>}
        </div>
      </div>
    )
  }
  const connected = list.filter(item => item.installed && item.on)
  const available = list.filter(item => !item.installed || !item.on)
  return <>
    {connected.length > 0 && <section><GroupHead label={t('connected')} n={connected.length} /><div className={css.list}>{connected.map(row)}</div></section>}
    {available.length > 0 && <section><GroupHead label={t('available')} n={available.length} /><div className={css.list}>{available.map(row)}</div></section>}
  </>
}

const scopeLabel = (t: CustomizeT, scope: SkillEntity['scope']): string => (scope === 'space' ? t('space') : scope === 'personal' ? t('personal') : t('fromPlugin'))

/** "Created by Atlas" tag; shown only when an agent wrote the skill, never for a member's own. */
function ActorTag({ t, model, by }: { readonly t: CustomizeT; readonly model: CustomizeModel; readonly by: string }): ReactNode {
  const agent = model.agents.find(item => item.id === by)
  if (agent === undefined) return null
  return <span className={css.actor}><Avatar kind="agent" name={agent.name} size={14} />{t('createdByName', { name: agent.name })}</span>
}

function AgentStack({ ids, model }: { readonly ids: readonly string[]; readonly model: CustomizeModel }): ReactNode {
  const names = ids.map(id => model.agents.find(agent => agent.id === id)?.name ?? id)
  return <span className={css.avstack} aria-label={names.join(', ')}>{names.map(name => <Avatar key={name} kind="agent" name={name} size={20} />)}</span>
}

function SkillsTab({ t, model, q, sel, onOpen, onNew, onSkillOn }: Pick<TabProps, 't' | 'model' | 'q' | 'sel' | 'onOpen'> & { readonly onNew: () => void; readonly onSkillOn: (id: string, on: boolean) => void }): ReactNode {
  const [scope, setScope] = useState<'all' | SkillEntity['scope']>('all')
  const shown = useMemo(() => model.skills.filter(skill => (scope === 'all' || skill.scope === scope) && matches(q, skill.name[1], skill.desc[1])), [model.skills, q, scope])
  if (model.skills.length === 0) return <EmptyState icon={IconChecklistOutlineRegular} title={t('noSkillsYet')} desc={t('aSkillIsAWritten')} action={<Button v="primary" icon={IconPlusOutlineRegular} onClick={onNew}>{t('newSkill')}</Button>} />
  return (
    <>
      <div className={css.scope}><Segmented variant="light" value={scope} onChange={setScope} items={[{ id: 'all', label: t('all') }, { id: 'space', label: t('space') }, { id: 'personal', label: t('personal') }, { id: 'plugin', label: t('plugin') }]} /></div>
      {shown.length === 0 ? <EmptyState icon={IconSearchOutlineRegular} title={t('noSkillsMatch', { q })} desc={t('tryAnotherKeywordOrCreate')} action={<Button onClick={onNew}>{t('newSkill')}</Button>} /> : (
        <div className={css.list}>{shown.map(skill => (
          <div className={css.row} key={skill.id} data-sel={sel === skill.id} data-dim={!skill.on}>
            <button type="button" className={css.open} aria-label={skill.name[1]} aria-expanded={sel === skill.id} onClick={() => { onOpen(skill.id) }}>
              <Glyph icon={IconSparkleRegular} />
              <span className={css.txt}>
                <span className={css.nm}><span className={`${css.trunc} ${css.mono}`}>{skill.name[1]}</span><Badge v="outline">{scopeLabel(t, skill.scope)}</Badge>{skill.draft === true && <Badge v="warning">{t('draft')}</Badge>}</span>
                <span className={`${css.ds} ${css.trunc}`}>{skill.desc[1]}</span>
              </span>
            </button>
            <div className={css.trail}>
              {skill.agents.length > 0 && <AgentStack ids={skill.agents} model={model} />}
              <Switch label={t('enable', { name: skill.name[1] })} checked={skill.on} onChange={(on) => { onSkillOn(skill.id, on) }} />
            </div>
          </div>
        ))}</div>
      )}
    </>
  )
}

interface PeekProps {
  readonly t: CustomizeT
  readonly model: CustomizeModel
  readonly onClose: () => void
  readonly onEnable: (id: string, on: boolean) => void
  readonly onInstall: (id: string) => void
  readonly onRemove: (item: PluginEntity) => void
  readonly onReauth: (id: string) => void
}

function PluginPeek({ t, model, item, onClose, onEnable, onInstall, onRemove, onReauth, onOpenPage }: PeekProps & { readonly item: PluginEntity; readonly onOpenPage: (id: string) => void }): ReactNode {
  const connector = item.kind === 'connector'
  const core = item.tier === 'core'
  return (
    <PeekFrame onClose={onClose}>
      <div className={css.peekH}>
        <Glyph icon={connector ? IconLinkOutlineRegular : IconPluginPinwheelOutlineRegular} large />
        <div className={css.grow}><h2 className={css.title}>{item.name}</h2><div className={css.badges}>{core && <Badge>{t('builtIn')}</Badge>}{item.tier === 'workspace' && <Badge v="outline">{t('space')}</Badge>}</div></div>
      </div>
      <p className={css.body}>{item.desc}</p>
      {connector && needsAttention(item) && <div className={css.banner} data-v={item.conn === 'error' ? 'danger' : 'warning'} role="alert"><I icon={IconWarningTriangleOutlineRegular} size={14} /><span className={css.grow}>{item.connNote ?? t('needsSignIn')}</span><Button size="xs" onClick={() => { onReauth(item.id) }}>{item.conn === 'error' ? t('retry') : t('reauthorize')}</Button></div>}
      <div className={css.props}>
        <div className={css.k}>{t('status')}</div>
        <div className={css.v}>{core ? t('alwaysOn') : connector ? (item.on && item.installed ? t('connected') : t('notConnected')) : <><Switch label={t('enabled')} checked={item.on} onChange={(on) => { onEnable(item.id, on) }} /><span>{item.on ? t('enabled') : t('disabled')}</span></>}</div>
        {item.version !== undefined && <><div className={css.k}>{t('version')}</div><div className={`${css.v} ${css.tnum}`}>{item.version}</div></>}
        {item.agents !== undefined && <><div className={css.k}>{t('usedBy')}</div><div className={css.v}>{item.agents.length === 0 ? t('noAgentUsesItYet') : <><AgentStack ids={item.agents} model={model} /><span>{item.agents.map(id => model.agents.find(agent => agent.id === id)?.name ?? id).join(t('list.sep'))}</span></>}</div></>}
      </div>
      <div className={css.foot}>
        <Button size="sm" onClick={() => { onOpenPage(item.id) }}>{t('openPage')}</Button>
        {!item.installed && <Button v="secondary" size="sm" icon={IconDownloadOutlineRegular} onClick={() => { onInstall(item.id) }}>{item.kind === 'connector' ? t('connect') : t('install')}</Button>}
        {item.installed && connector && item.on && <Button v="secondary" size="sm" onClick={() => { onEnable(item.id, false) }}>{t('disconnect')}</Button>}
        {item.installed && !core && <Button v="danger" size="sm" onClick={() => { onRemove(item) }}>{connector ? t('removeAction') : t('uninstall')}</Button>}
      </div>
    </PeekFrame>
  )
}

function SkillPeek({ t, model, skill, onClose, onEdit, onDelete }: Pick<PeekProps, 't' | 'model' | 'onClose'> & { readonly skill: SkillEntity; readonly onEdit: () => void; readonly onDelete: () => void }): ReactNode {
  const readonly = skill.scope === 'plugin'
  return (
    <PeekFrame onClose={onClose}>
      <div className={css.peekH}><Glyph icon={IconSparkleRegular} /><div className={css.grow}><h2 className={`${css.title} ${css.mono}`}>{skill.name[1]}</h2><div className={css.badges}><Badge v="outline">{scopeLabel(t, skill.scope)}</Badge>{skill.draft === true && <Badge v="warning">{t('draftAwaitingYourReview')}</Badge>}</div></div></div>
      <p className={css.body}>{skill.desc[1]}</p>
      <ActorTag t={t} model={model} by={skill.by} />
      <div className={css.actions}><Button size="sm" icon={IconEditOutlineRegular} onClick={onEdit} disabled={readonly}>{t('edit')}</Button></div>
      {readonly && <p className={css.caption}>{t('providedByThePluginAnd', { from: skill.from ?? '' })}</p>}
      <div className={css.props}>
        <div className={css.k}>{t('scope')}</div><div className={css.v}>{scopeLabel(t, skill.scope)}</div>
        <div className={css.k}>{t('usedBy')}</div><div className={css.v}>{skill.agents.length === 0 ? t('noAgentUsesItYet') : <AgentStack ids={skill.agents} model={model} />}</div>
      </div>
      <div className={css.caption}>{t('skillFileLabel')}</div>
      <pre className={css.pre}>{skill.body}</pre>
      {!readonly && <div className={css.foot}><Button v="danger" size="sm" icon={IconTrashOutlineRegular} onClick={onDelete}>{t('delete')}</Button></div>}
    </PeekFrame>
  )
}

const NAME = /^[a-z0-9][a-z0-9-]{0,47}$/
const BODY_MAX = 4000

function SkillEditor({ t, model, skill, onClose, onSave }: { readonly t: CustomizeT; readonly model: CustomizeModel; readonly skill: SkillEntity | undefined; readonly onClose: () => void; readonly onSave: (draft: { name: string; desc: string; body: string; scope: 'space' | 'personal'; agents: string[] }) => void }): ReactNode {
  const [name, setName] = useState(skill?.name[1] ?? '')
  const [desc, setDesc] = useState(skill?.desc[1] ?? '')
  const [body, setBody] = useState(skill?.body ?? '')
  const [scope, setScope] = useState<'space' | 'personal'>(skill?.scope === 'personal' ? 'personal' : 'space')
  const [agents, setAgents] = useState<string[]>([...skill?.agents ?? []])
  const clash = model.skills.some(other => other.id !== skill?.id && other.name[1] === name)
  const nameError = name === '' ? undefined : !NAME.test(name) ? t('lowercaseLettersDigitsAndHyphens') : clash ? t('aSkillWithThisName') : undefined
  const over = body.length > BODY_MAX
  const ok = name !== '' && nameError === undefined && desc.trim() !== '' && body.trim() !== '' && !over
  const save = (): void => { if (ok) onSave({ name, desc, body, scope, agents }) }
  const discard = { title: t('discardUnsavedChanges'), body: t('yourEditsToThisSkill'), confirm: t('discard'), cancel: t('keepEditing') }
  return (
    <Dialog title={skill === undefined ? t('newSkill') : t('editSkill')} description={t('aSkillIsWrittenInstructions')} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={save}
      dirty={name !== '' || desc !== '' || body !== ''} discard={discard}
      footer={<><Button v="ghost" onClick={onClose}>{t('cancel')}</Button><Button v="primary" disabled={!ok} onClick={save}>{skill === undefined ? t('create') : t('save')}</Button></>}>
      <div className={css.form}>
        <lab.Field label={t('name')} {...nameError === undefined ? { hint: t('agentsUseThisNameTo2') } : { error: nameError }}><lab.Input value={name} onChange={(event) => { setName(event.target.value) }} placeholder="release-notes" /></lab.Field>
        <lab.Field label={t('description')} hint={t('oneSentenceWhenShouldThis')}><lab.Input value={desc} onChange={(event) => { setDesc(event.target.value) }} /></lab.Field>
        <div className={css.chips} role="group" aria-label={t('scope')}>
          <Chip on={scope === 'space'} onClick={() => { setScope('space') }}>{t('spaceAllMembersAndAgents')}</Chip>
          <Chip on={scope === 'personal'} onClick={() => { setScope('personal') }}>{t('personalOnlyMe')}</Chip>
        </div>
        <lab.Field label={t('skillFileLabel')} {...over ? { error: t('charactersOver', { n: body.length - BODY_MAX }) } : { hint: `${body.length} / ${BODY_MAX}` }}><textarea className={css.area} rows={8} value={body} onChange={(event) => { setBody(event.target.value) }} aria-label={t('skillFileLabel')} /></lab.Field>
        {model.agents.length > 0 && <div className={css.chips} role="group" aria-label={t('whichAgentsCanUseIt')}>{model.agents.map(agent => <Chip key={agent.id} on={agents.includes(agent.id)} onClick={() => { setAgents(agents.includes(agent.id) ? agents.filter(id => id !== agent.id) : [...agents, agent.id]) }}>{agent.name}</Chip>)}</div>}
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

type Dlg =
  | { readonly kind: 'skill'; readonly skill?: SkillEntity }
  | { readonly kind: 'remove'; readonly item: PluginEntity }
  | { readonly kind: 'delete'; readonly skill: SkillEntity }
  | { readonly kind: 'automation'; readonly item?: AutomationItem }
  | { readonly kind: 'deleteAutomation'; readonly item: AutomationItem }

/**
 * Customize page.
 * @param props - copy, the model hook, and the commands.
 * @returns the page.
 */
export function Customize({ t, useModel, commands }: CustomizeProps): ReactNode {
  const model = useModel(state => state)
  const [tab, setTab] = useState<Tab>('plugins')
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [sel, setSel] = useState('')
  const [page, setPage] = useState<string | null>(null)
  const [dialog, setDialog] = useState<Dlg | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const report = (outcome: Outcome, done: string): void => {
    if (outcome.ok) setNotice({ text: done, undo: outcome.undo })
    else setNotice({ text: t(outcome.key) })
  }
  const run = (work: Promise<Outcome>, done: string): void => { void work.then((outcome) => { report(outcome, done) }) }
  const enable = (id: string, on: boolean): void => { run(commands.setEnabled(id, on), on ? t('enabled') : t('disabled')) }
  const install = (id: string): void => { run(commands.install(id), t('installed')) }
  const reauth = (id: string): void => { run(commands.reauth(id), t('connected')) }
  const open = (id: string): void => { setSel(sel === id ? '' : id) }
  const go = (next: Tab): void => { setTab(next); setSel(''); setFilter('all') }
  const attention = model.connectors.filter(needsAttention).length
  const selPlugin = [...model.plugins, ...model.connectors].find(item => item.id === sel)
  const selSkill = model.skills.find(skill => skill.id === sel)
  const selAuto = model.automations.find(item => item.id === sel)
  const tabProps: TabProps = { t, model, q, filter, sel, onOpen: open, onEnable: enable, onInstall: install, onReauth: reauth }
  const searchable = (tab !== 'skills' || model.skills.length > 0) && (tab !== 'automations' || model.automations.length > 0)
  const primary = tab === 'skills' && model.skills.length > 0
    ? <Button v="primary" icon={IconPlusOutlineRegular} onClick={() => { setDialog({ kind: 'skill' }) }}>{t('newSkill')}</Button>
    : tab === 'automations' && model.automations.length > 0
      ? <Button v="primary" icon={IconPlusOutlineRegular} onClick={() => { setDialog({ kind: 'automation' }) }}>{t('newAutomation')}</Button>
      : null
  let body: ReactNode
  if (model.status === 'error') body = <ErrorState title={t('couldNotLoadCustomize')} desc={t('theConnectionToTheWorkspace')} retryLabel={t('retry')} onRetry={() => { commands.reload() }} />
  else if (model.status === 'loading') body = <Rows label={t('loading')} />
  else if (tab === 'plugins') body = <PluginsTab {...tabProps} />
  else if (tab === 'discover') body = <DiscoverTab {...tabProps} />
  else if (tab === 'connectors') body = <ConnectorsTab {...tabProps} />
  else if (tab === 'automations') body = <AutomationsTab t={t} model={model} q={q} sel={sel} onOpen={open} onNew={() => { setDialog({ kind: 'automation' }) }} onToggle={(item, on) => { run(commands.setAutomationActive(item.kind, item.id, on), on ? t('resumed') : t('paused')) }} />
  else body = <SkillsTab t={t} model={model} q={q} sel={sel} onOpen={open} onNew={() => { setDialog({ kind: 'skill' }) }} onSkillOn={(id, on) => { run(commands.setSkillOn(id, on), on ? t('enabled') : t('disabled')) }} />
  const peek = selPlugin !== undefined && tab !== 'skills' && tab !== 'automations'
    ? <PluginPeek t={t} model={model} item={selPlugin} onClose={() => { setSel('') }} onEnable={enable} onInstall={install} onReauth={reauth} onRemove={(item) => { setDialog({ kind: 'remove', item }) }} onOpenPage={setPage} />
    : selSkill !== undefined && tab === 'skills'
      ? <SkillPeek t={t} model={model} skill={selSkill} onClose={() => { setSel('') }} onEdit={() => { setDialog({ kind: 'skill', skill: selSkill }) }} onDelete={() => { setDialog({ kind: 'delete', skill: selSkill }) }} />
      : selAuto !== undefined && tab === 'automations'
        ? <AutomationPeek t={t} model={model} item={selAuto} onClose={() => { setSel('') }} onToggle={(on) => { run(commands.setAutomationActive(selAuto.kind, selAuto.id, on), on ? t('resumed') : t('paused')) }} onRunNow={() => { run(commands.runNow(selAuto.kind, selAuto.id), t('runStarted')) }} onEdit={() => { setDialog({ kind: 'automation', item: selAuto }) }} onDelete={() => { setDialog({ kind: 'deleteAutomation', item: selAuto }) }} />
        : null
  return (
    <div className={css.cz}>
      {page !== null && <PluginPage t={t} model={model} item={[...model.plugins, ...model.connectors].find(item => item.id === page)} backLabel={tab === 'discover' ? t('discover') : tab === 'connectors' ? t('connectorsApps') : t('plugins')} onBack={() => { setPage(null) }} onEnable={enable} onInstall={install} onRemove={(item) => { setDialog({ kind: 'remove', item }) }} />}
      {page === null && <div className={css.main} role="region" aria-label={t('customize')}>
        <PageFrame width="wide" className={css.in} style={{ boxSizing: 'border-box' }}>
          <PageHeader title={t('customize')} desc={t('managePluginsConnectedAppsAnd')} actions={primary} />
          {!model.online && <div className={css.banner} data-v="warning" role="status">{t('youAreOfflineChangesSync')}</div>}
          <Tabs value={tab} onChange={(id) => { go(id as Tab) }} items={[
            { id: 'plugins', label: t('plugins'), count: model.plugins.filter(item => item.installed).length },
            { id: 'discover', label: t('discover') },
            { id: 'connectors', label: t('connectorsApps'), count: model.connectors.length },
            { id: 'skills', label: t('skills'), count: model.skills.length },
            { id: 'automations', label: t('automations'), count: model.automations.length },
          ]} />
          {searchable && tab !== 'discover' && (
            <div className={css.bar}>
              <div className={css.input}><I icon={IconSearchOutlineRegular} /><input aria-label={t('search')} placeholder={tab === 'plugins' ? t('searchPlugins') : tab === 'connectors' ? t('searchConnectors') : tab === 'automations' ? t('searchAutomations') : t('searchSkills')} value={q} onChange={(event) => { setQ(event.target.value) }} />{q !== '' && <button type="button" className={css.clear} aria-label={t('clearSearch')} onClick={() => { setQ('') }}><I icon={IconCloseOutlineRegular} size={14} /></button>}</div>
              <span className={css.grow} />
              {tab !== 'skills' && tab !== 'automations' && <Segmented variant="light" value={filter} onChange={setFilter} items={[{ id: 'all', label: t('all') }, { id: 'on', label: t('enabled') }, ...tab === 'connectors' ? [{ id: 'attn' as const, label: attention > 0 ? t('needsAttention', { n: attention }) : t('needsAttention') }] : []]} />}
            </div>
          )}
          {tab === 'discover' && <div className={css.bar}><div className={css.input}><I icon={IconSearchOutlineRegular} /><input aria-label={t('searchTheMarketplace')} placeholder={t('searchPluginsAndConnectors')} value={q} onChange={(event) => { setQ(event.target.value) }} /></div></div>}
          {body}
        </PageFrame>
      </div>}
      {page === null && peek !== null && <aside className={css.aside}>{peek}</aside>}
      {dialog?.kind === 'skill' && <SkillEditor t={t} model={model} skill={dialog.skill} onClose={() => { setDialog(null) }} onSave={(draft) => { setDialog(null); run(commands.saveSkill(draft, dialog.skill), dialog.skill === undefined ? t('skillCreated') : t('skillSaved')) }} />}
      {dialog?.kind === 'automation' && <AutomationEditor t={t} model={model} item={dialog.item} onClose={() => { setDialog(null) }} onSave={(draft) => { setDialog(null); run(commands.saveAutomation(draft, dialog.item), dialog.item === undefined ? t('automationCreated') : t('automationSaved')) }} />}
      {dialog?.kind === 'deleteAutomation' && <Confirm t={t} title={t('deleteAutomation', { name: dialog.item.title })} confirm={t('delete')} lines={[t('deleteAutomationConfirm')]} onClose={() => { setDialog(null) }} onConfirm={() => { const { item } = dialog; setDialog(null); setSel(''); run(commands.deleteAutomationItem(item.kind, item.id), t('automationDeleted')) }} />}
      {dialog?.kind === 'delete' && <Confirm t={t} title={t('deleteSkill', { name: dialog.skill.name[1] })} confirm={t('delete')} lines={[...dialog.skill.agents.length > 0 ? [t('canNoLongerLoadIt', { names: dialog.skill.agents.map(id => model.agents.find(agent => agent.id === id)?.name ?? id).join(t('list.sep')) })] : [], t('runningSessionsOnlyNoticeOn')]} onClose={() => { setDialog(null) }} onConfirm={() => { const { skill } = dialog; setDialog(null); setSel(''); run(commands.deleteSkill(skill.id), t('skillDeleted')) }} />}
      {dialog?.kind === 'remove' && <Confirm t={t} title={t('remove', { name: dialog.item.name })} confirm={t('removeAction')} lines={[t('callsInFlightFinishFirst'), ...dialog.item.agents !== undefined && dialog.item.agents.length > 0 ? [t('loseItsTools', { names: dialog.item.agents.map(id => model.agents.find(agent => agent.id === id)?.name ?? id).join(t('list.sep')) })] : []]} onClose={() => { setDialog(null) }} onConfirm={() => { const { item } = dialog; setDialog(null); setSel(''); run(commands.remove(item.id), t('removed')) }} />}
      {notice !== null && <Toast text={notice.text} tone="success" {...notice.undo === undefined ? {} : { actions: [{ label: t('undo'), onClick: () => { void notice.undo?.().then((outcome) => { report(outcome, t('undone')) }) } }] }} onDone={() => { setNotice(null) }} />}
    </div>
  )
}
