/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Dialogs over the Docs page: share (canonical PersonPicker/PersonAvatar), new page/templates, save/manage templates, import/export, move, delete, and trash. */
import { strToU8, zipSync } from 'fflate'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  Download, FileText, Link2, Lock, Ellipsis, RotateCcw, Upload, Folder, ListChecks, NotebookPen, Rocket,
  ScrollText, Table2, Wrench,
} from 'lucide-react'
import {
  Button, ConfirmDialog, CreateDialog, Dialog, IconChevronRightOutlineRegular,
  IconFolderOpenOutlineRegular, IconTrashOutlineRegular, PropertyPill, QuietField,
  SettingRow, SettingsDialog, Skeleton, Switch, kit, EmptyState,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { DocsController, Outcome } from './controller.ts'
import { DEFAULT_SCHEMA, buildCellLookups, parseCsvBundle } from './database-csv.ts'
import { assetIds, embedAssets, packAssets, pageHtml, portableMarkdown, safeFileName } from './export-page.ts'
import type { DocsKey, DocsT } from './locales.ts'
import { setCustomTemplates, allTemplates, templateNameProblem, getCustomTemplates, useCustomTemplates, type CustomTemplate } from './templates.ts'
import { personOf } from './people.ts'
import { backlinksOf, buildTree, descendantsOf, docIcon, flatten, type TreeNode } from './tree.ts'
import type { LinkDays, PageLinkView } from './page-link.ts'
import type { DocEntity, DocTemplateEntity, Person, TemplateMeta } from './types.ts'
import css from './Docs.module.css'

const { Badge, I, IconButton, Menu, PersonAvatar, Segmented, SelectMenu } = kit

/** Props every dialog shares. */
export interface DialogProps {
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly commands: DocsController
  readonly docs: readonly DocEntity[]
  readonly people: readonly Person[]
  /** Report an outcome: a failure shows its reason, a success with an undo offers it. */
  readonly report: (outcome: Outcome, done?: string) => void
  readonly onClose: () => void
}

const cancel = (t: DocsT): { cancelLabel: string; closeLabel: string } => ({ cancelLabel: t('cancel'), closeLabel: t('close') })

/** Largest file the import reads, in bytes; a stored page holds at most two million characters. */
const IMPORT_LIMIT = 2_000_000

/** A JSON copy of typed data for an action input. */
const asJson = (value: object): Record<string, JsonValue> => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>

const scopeKey = (tpl: CustomTemplate): 'tpl.scopeSpace' | 'tpl.scopeMine' | 'tpl.scopeLocal' =>
  tpl.scope === 'mine' ? 'tpl.scopeMine' : tpl.shared === true ? 'tpl.scopeSpace' : 'tpl.scopeLocal'

/** The properties of a page that a page made from its template starts with. */
function templateMetaOf(doc: DocEntity): TemplateMeta | undefined {
  const meta: TemplateMeta = {
    ...doc.status === undefined ? {} : { status: doc.status },
    ...doc.project === undefined ? {} : { project: doc.project },
    ...doc.goal === undefined ? {} : { goal: doc.goal },
    ...doc.owner === undefined ? {} : { owner: doc.owner },
    ...doc.cover === undefined ? {} : { cover: doc.cover },
    ...doc.icon === undefined ? {} : { icon: doc.icon },
  }
  return Object.keys(meta).length === 0 ? undefined : meta
}

/** Role menu of one person on the share list. */
function RoleMenu({
  t, value, onChange, onRemove,
}: {
  readonly t: DocsT
  readonly value: 'edit' | 'view'
  readonly onChange: (role: 'edit' | 'view') => void
  readonly onRemove: () => void
}): ReactNode {
  return (
    <Menu align="end" width={200} label={t('share.role')}
      trigger={p => <Button variant="ghost" size="sm" ref={p.ref} className={`${css.roleButton} ${css.edgeEnd}`} aria-expanded={p.open} aria-haspopup="menu" onClick={p.onClick}>
        {t(value === 'edit' ? 'role.canEdit' : 'role.canView')}<I icon={IconChevronRightOutlineRegular} size={12} /></Button>}
      items={[
        { id: 'edit', label: t('role.canEdit'), checked: value === 'edit', role: 'menuitemradio', onSelect: () => { onChange('edit') } },
        { id: 'view', label: t('role.canView'), checked: value === 'view', role: 'menuitemradio', onSelect: () => { onChange('view') } },
        { type: 'sep' }, { id: 'remove', label: t('share.remove'), danger: true, onSelect: onRemove },
      ]} />
  )
}

/** The public link of a page: how long it opens the page, publishing or replacing it, and revoking it. */
function PublicLinkRows({ t, lang, commands, doc, report, view, onRevoke }: Pick<DialogProps, 't' | 'lang' | 'commands' | 'report'> & {
  readonly doc: DocEntity
  readonly view: PageLinkView
  readonly onRevoke: () => void
}): ReactNode {
  const [days, setDays] = useState<LinkDays>(7)
  const [allow, setAllow] = useState(false)
  const { link, url, busy } = view
  if (link === 'loading') return <SettingRow label={t('share.link')} control={<Skeleton width={96} height={14} />} />
  if (typeof link === 'string') return <SettingRow label={t('share.link')} desc={t(link === 'refused' ? 'share.link.ownerOnly' : 'share.link.unknown')} />
  if (!link.available && doc.restricted !== true) {
    return <SettingRow label={t('share.link')} desc={t(doc.restrictedBy !== undefined ? 'reason.doc.parent-restricted'
      : link.reason === 'no-http-server' ? 'share.link.noServer' : 'share.link.unsupported')} />
  }
  const copy = (address: string): void => {
    void (navigator as { readonly clipboard?: Clipboard }).clipboard?.writeText(address).catch(() => undefined)
    report({ ok: true, value: null }, t('share.copied'))
  }
  return <>
    <SettingRow label={t('share.linkRole')} control={<span className={css.caption}>{t('role.view')}</span>} />
    <SettingRow
      label={t('share.link.comments')}
      desc={t('share.link.commentsNote')}
      control={<Switch label={t('share.link.comments')} checked={link.enabled ? link.comments === true : allow} disabled={busy}
        onChange={(next) => {
          setAllow(next)
          if (link.enabled) void commands.links.setComments(doc.id, next).then((done) => { if (!done) report({ ok: false, key: 'share.link.failed' }) })
        }} />} />
    <SettingRow
      label={t('share.link.expires')}
      desc={!link.enabled ? undefined : link.expiresAt === undefined ? t('share.link.noEnd')
        : t('share.link.until', { date: new Date(link.expiresAt).toLocaleDateString(lang, { month: 'short', day: 'numeric' }) })}
      control={<SelectMenu<'7' | '30' | 'never'> quiet matchWidth={false} ariaLabel={t('share.link.expires')}
        value={days === null ? 'never' : `${days}`} onChange={(value) => { setDays(value === 'never' ? null : value === '7' ? 7 : 30) }}
        options={[{ id: '7', label: t('share.link.days', { count: 7 }) }, { id: '30', label: t('share.link.days', { count: 30 }) }, { id: 'never', label: t('share.link.never') }]} />} />
    <SettingRow
      label={t('share.link')}
      desc={!link.enabled ? t('share.link.publishNote') : `${t(url === undefined ? 'share.link.once' : 'share.link.ready')}${link.reachability === 'local-only' ? ` ${t('share.link.local')}` : ''}`}
      control={url !== undefined && link.enabled
        ? <Button size="sm" variant="ghost" icon={<Link2 size={14} />} onClick={() => { copy(url) }}>{t('share.link.copy')}</Button>
        : <Button size="sm" variant={link.enabled ? 'ghost' : 'primary'} disabled={busy} onClick={() => { void commands.publishLink(doc, days, link.enabled ? link.comments === true : allow).then((outcome) => { report(outcome) }) }}>{t(link.enabled ? 'share.link.replace' : 'share.link.publish')}</Button>} />
    {link.enabled ? <SettingRow label={t('share.revokeLink')} desc={t('share.link.publishNote')}
      control={<Button size="sm" variant="danger-text" disabled={busy} onClick={onRevoke}>{t('share.revokeLinkAsk')}</Button>} /> : null}
  </>
}

/**
 * Share dialog: people and agents with access, whether the page follows its parent and the Space, and its public link.
 * @param props - doc, commands, and people.
 * @returns the dialog.
 */
export function ShareDialog({ t, lang, commands, docs, doc, people, report, onClose, viewOnly = false }: DialogProps & {
  readonly doc: DocEntity
  /** Set when the member opened the page without edit access, so no control shows before the Host answers. */
  readonly viewOnly?: boolean
}): ReactNode {
  const { links } = commands
  const view = useSyncExternalStore(listener => links.view.subscribe(listener), () => links.view.getSnapshot())
  const linked = typeof view?.link === 'object' && view.link.enabled
  const [revoking, setRevoking] = useState<'restricted' | 'workspace'>()
  const [mayShare, setMayShare] = useState(!viewOnly)
  const closed = doc.restricted === true
  useEffect(() => {
    let live = true
    void commands.mayShare(doc.id).then((may) => { if (live) setMayShare(may && !viewOnly) })
    void links.open(doc.id)
    return () => { live = false }
  }, [commands, links, doc.id, closed, viewOnly])
  const above = doc.restrictedBy === undefined ? undefined : docs.find(item => item.id === doc.restrictedBy)
  const general = view?.choosing === true || linked ? 'link' : closed || doc.restrictedBy !== undefined ? 'restricted' : 'workspace'
  const owner = doc.by === undefined ? undefined : personOf(people, doc.by)
  const [query, setQuery] = useState('')
  const shares = doc.shares.filter(entry => entry.who !== doc.by)
  const candidates = people.filter(person => person.id !== doc.by && !shares.some(share => share.who === person.id)
    && person.name.toLowerCase().includes(query.trim().toLowerCase()))
  const parent = docs.find(item => item.id === doc.parent)
  const share = async (who: string, role: 'edit' | 'view'): Promise<void> => { report(await commands.run('shareDoc', { doc: doc.id, who, role })) }
  const restrict = async (restricted: boolean): Promise<void> => {
    report(await commands.run('setDocAccess', { doc: doc.id, restricted }), t(restricted ? 'share.stopped' : 'share.inherited'))
  }
  const choose = (next: 'restricted' | 'workspace' | 'link'): void => {
    if (next === 'link') { links.choose(true); return }
    // Leaving the public link destroys its address, so that is confirmed first.
    if (linked) { setRevoking(next); return }
    links.choose(false)
    // Below a restricted page the Host refuses to open this one and says why.
    if (next === 'restricted' ? !closed : closed || doc.restrictedBy !== undefined) void restrict(next === 'restricted')
  }
  const revoke = async (next: 'restricted' | 'workspace'): Promise<void> => {
    setRevoking(undefined)
    if (!await links.revoke(doc.id)) { report({ ok: false, key: 'share.link.failed' }); return }
    report({ ok: true, value: null }, t('share.revoked'))
    if (next === 'restricted') await restrict(true)
  }
  const copyLink = (): void => {
    const url = typeof window === 'undefined' ? doc.id : `${window.location.origin}${window.location.pathname}#/docs/${doc.id}`
    void (navigator as { readonly clipboard?: Clipboard }).clipboard?.writeText(url).catch(() => undefined)
    report({ ok: true, value: null }, t('share.copied'))
  }
  return <>
    <SettingsDialog title={t('share.title', { title: doc.title })} size="md" onClose={onClose} closeLabel={t('close')}
      footer={<><Button variant="ghost" className={css.footStart} icon={<Link2 size={14} />} onClick={copyLink}>{t('share.copyLink')}</Button><span className={css.grow} /><Button variant="ghost" onClick={onClose}>{t('done')}</Button></>}>
      {mayShare
        ? <QuietField autoFocus value={query} onChange={setQuery} label={t('share.add')} placeholder={t('share.add')} width="100%" />
        : <SettingRow label={t('share.viewer')} desc={t('share.viewer.desc')} control={<I icon={Lock} size={14} />} />}
      {query === '' ? null : candidates.length === 0 ? <p className={css.caption}>{t('share.noMatch')}</p> : candidates.map(person => (
        <SettingRow key={person.id}
          leading={<PersonAvatar id={person.id} kind={person.kind} name={person.name} avatar={person.avatar} size={22} presence />}
          label={person.name}
          desc={person.kind === 'agent' ? t('person.agent') : undefined}
          onClick={() => { setQuery(''); void share(person.id, 'view') }}
          control={<span className={css.caption}>{t('share.addAction')}</span>} />
      ))}
      {owner === undefined ? null : <SettingRow
        leading={<PersonAvatar id={owner.id} kind={owner.kind} name={owner.name} avatar={owner.avatar}
          online={owner.kind === 'agent' && owner.online} size={24} presence />}
        label={<>{owner.name}{owner.self ? <span className={css.dim}> {t('share.you')}</span> : null}</>}
        control={<span className={css.ownerRole}>{t('role.owner')}</span>} />}
      {shares.map((entry) => {
        const person = personOf(people, entry.who)
        return <SettingRow key={entry.who}
          leading={<PersonAvatar id={person.id} kind={person.kind} name={person.name} avatar={person.avatar}
            online={person.kind === 'agent' && person.online} size={24} presence />}
          label={person.name}
          desc={person.kind === 'agent' ? t('share.agentNote') : undefined}
          control={!mayShare ? <span className={css.ownerRole}>{t(entry.role === 'edit' ? 'role.canEdit' : 'role.canView')}</span> : <RoleMenu t={t} value={entry.role} onChange={(role) => { void share(entry.who, role) }}
            onRemove={() => { void commands.run('unshareDoc', { doc: doc.id, who: entry.who }).then((outcome) => { report(outcome, t('share.removed', { name: person.name })) }) }} />} />
      })}
      {parent === undefined ? null : <SettingRow label={t('share.inherit')}
        desc={closed ? t('share.inherit.stopped') : t('share.inherit.desc', { parent: parent.title })}
        control={<Button size="sm" variant="ghost" className={css.edgeEnd} disabled={!mayShare} onClick={() => { choose(closed ? 'workspace' : 'restricted') }}>{t(closed ? 'share.inherit.resume' : 'share.inherit.stop')}</Button>} />}
      <SettingRow
        label={t('share.general')}
        desc={general === 'link' ? t('share.link.desc') : closed ? t('share.general.desc')
          : general === 'restricted' ? t('share.general.above', { parent: above?.title ?? t('share.aboveUnnamed') })
            : t('share.general.workspace', { space: commands.spaceTitle() || t('share.thisSpace') })}
        control={!mayShare
          ? <span className={css.caption}>{t(general === 'link' ? 'share.publicLink' : general === 'restricted' ? 'share.restricted' : 'share.workspace')}</span>
          : <span className={css.edgeEnd}><SelectMenu<'restricted' | 'workspace' | 'link'>
            quiet
            matchWidth={false}
            ariaLabel={t('share.general')}
            value={general}
            onChange={choose}
            options={[
              { id: 'restricted', label: t('share.restricted') },
              { id: 'workspace', label: t('share.workspace') },
              { id: 'link', label: t('share.publicLink') },
            ]}
          /></span>} />
      {general === 'link' && view !== null ? <PublicLinkRows t={t} lang={lang} commands={commands} doc={doc} report={report} view={view} onRevoke={() => { setRevoking('workspace') }} /> : null}
    </SettingsDialog>
    {revoking === undefined ? null : <ConfirmDialog title={t('share.revokeTitle')} confirmLabel={t('share.revokeLink')} {...cancel(t)}
      onClose={() => { setRevoking(undefined) }} onConfirm={() => { void revoke(revoking) }}>{t('share.revokeBody')}</ConfirmDialog>}
  </>
}

/** Built-in document template identifiers. */
export type BuiltinTemplateId = 'blank' | 'meeting' | 'brief' | 'runbook' | 'decision' | 'db' | 'checklist'

const STARTERS: readonly { readonly id: BuiltinTemplateId; readonly icon: typeof FileText }[] = [
  { id: 'blank', icon: FileText },
  { id: 'meeting', icon: NotebookPen },
  { id: 'brief', icon: Rocket },
  { id: 'runbook', icon: Wrench },
  { id: 'decision', icon: ScrollText },
  { id: 'db', icon: Table2 },
  { id: 'checklist', icon: ListChecks },
]

/**
 * Resolve the Markdown starter body for one built-in template id.
 * @param id - built-in template identifier.
 * @param t - localized Docs translator.
 * @returns template Markdown string.
 */
export function templateBody(id: BuiltinTemplateId, t: DocsT): string {
  switch (id) {
    case 'blank':
    case 'db':
      return ''
    case 'meeting':
      return t('tpl.body.meeting')
    case 'brief':
      return t('tpl.body.brief')
    case 'runbook':
      return t('tpl.body.runbook')
    case 'decision':
      return t('tpl.body.decision')
    case 'checklist':
      return t('tpl.body.checklist')
  }
}

/**
 * New-page dialog under the open page: all 7 built-in templates plus custom templates, preserving `desc`.
 * @param props - parent doc, commands, and the open callback.
 * @returns the dialog.
 */
export function TemplatesDialog({ t, commands, docs, parent, report, onClose, onOpen, onManage }: DialogProps & { readonly parent: DocEntity | null; readonly onOpen: (id: string) => void; readonly onManage: () => void }): ReactNode {
  const custom = allTemplates(commands.source.getSnapshot().templates, useCustomTemplates())
  const [chosen, setChoice] = useState<string>()
  // Custom templates can load after the dialog opened.
  const choice = chosen ?? custom.find(tpl => tpl.isDefault)?.id ?? 'blank'
  const [title, setTitle] = useState('')
  const [desc, setDesc] = useState('')
  const parentId = parent?.id ?? null
  const siblings = docs.filter(doc => doc.trashed !== true && doc.parent === parentId).map(doc => doc.title.toLowerCase())
  const dup = title.trim() !== '' && siblings.includes(title.trim().toLowerCase())
  const create = async (): Promise<void> => {
    const base = title.trim() === '' ? t('title.untitled') : title.trim()
    const customMatch = custom.find(tpl => tpl.id === choice)
    const isDb = choice === 'db' || customMatch?.db !== undefined
    const outcome = await commands.run('createDoc', {
      title: dup ? `${base} (2)` : base, parent: parentId, kind: isDb ? 'db' : 'page',
      ...customMatch?.db === undefined ? {} : asJson({ views: customMatch.db.views, schema: customMatch.db.schema }),
    })
    report(outcome)
    if (outcome.ok) {
      const id = (outcome.value as { readonly id: string }).id
      if (customMatch?.shared === true) await commands.run('useDocTemplate', { id: customMatch.id })
      else if (customMatch !== undefined) setCustomTemplates(getCustomTemplates().map(tpl => (tpl.id === choice ? { ...tpl, used: tpl.used + 1 } : tpl)))
      const { icon, ...meta } = customMatch?.meta ?? {}
      if (Object.keys(meta).length > 0) report(await commands.run('setDocMeta', { id, ...meta }))
      if (icon !== undefined) report(await commands.run('setDocIcon', { id, icon }))
      if (choice !== 'db') {
        const baseBody = customMatch !== undefined ? customMatch.body : templateBody(choice as BuiltinTemplateId, t)
        const trimmedDesc = desc.trim()
        const fullBody = trimmedDesc === '' ? baseBody : baseBody === '' ? `${trimmedDesc}\n` : `${trimmedDesc}\n\n${baseBody}`
        if (fullBody !== '') report(await commands.run('writeDoc', { id, text: fullBody }))
      }
      onOpen(id)
    }
    onClose()
  }
  const activeCustom = custom.find(tpl => tpl.id === choice)
  const descKey = (`new.${choice}.desc`) as 'new.blank.desc' | 'new.db.desc' | 'new.meeting.desc' | 'new.brief.desc' | 'new.runbook.desc' | 'new.decision.desc' | 'new.checklist.desc'
  const choiceDesc = activeCustom !== undefined
    ? t(scopeKey(activeCustom))
    : t(descKey)
  return (
    <CreateDialog heading={t('new.title')} context={<PropertyPill label={t('new.location')} icon={<I icon={Folder} size={14} />}>{parent?.title ?? t('new.top')}</PropertyPill>}
      title={title} onTitle={setTitle} titlePlaceholder={t('title.untitled')} titleLabel={t('title.label')} desc={desc} onDesc={setDesc} descPlaceholder={t('new.desc')}
      pills={[
        ...STARTERS.map(starter => (
          <PropertyPill key={starter.id} label={t(`starter.${starter.id}`)} active={choice === starter.id} icon={<I icon={starter.icon} size={14} />}
            onClick={() => { setChoice(starter.id) }}>{t(`starter.${starter.id}`)}</PropertyPill>
        )),
        ...custom.map(tpl => (
          <PropertyPill key={tpl.id} label={tpl.title} active={choice === tpl.id} icon={<I icon={FileText} size={14} />}
            onClick={() => { setChoice(tpl.id) }}>{tpl.title}</PropertyPill>
        )),
      ]}
      createLabel={t('new.create')} onCreate={() => { void create() }} onClose={onClose} {...cancel(t)} dirty={title.trim() !== '' || desc.trim() !== ''}
      discard={{ title: t('discard.title'), body: t('discard.body'), confirm: t('discard.confirm'), cancel: t('discard.keep') }}>
      <p className={css.newHint} role="status">{choiceDesc}{dup ? ` · ${t('new.dup', { title: title.trim() })}` : ''}</p>
      <div className={css.row}><Button variant="ghost" size="sm" className={css.edgeStart} onClick={onManage}>{t('tpl.manageTitle')}</Button></div>
    </CreateDialog>
  )
}

/**
 * Save the current page as a template: its body, its properties and, for a database, its views and columns.
 * @param props - doc, current body text, and dialog callbacks.
 * @returns the dialog.
 */
export function SaveTemplateDialog({ t, commands, doc, bodyText, report, onClose }: DialogProps & { readonly doc: DocEntity; readonly bodyText: string }): ReactNode {
  const list = allTemplates(commands.source.getSnapshot().templates, useCustomTemplates())
  const [name, setName] = useState(doc.title)
  const [scope, setScope] = useState<'space' | 'mine'>('space')
  const [touched, setTouched] = useState(false)
  const problem = templateNameProblem(name, list.map(tpl => tpl.title))
  const save = async (): Promise<void> => {
    setTouched(true)
    if (problem !== null) return
    const title = name.trim()
    const meta = templateMetaOf(doc)
    const extra = {
      ...meta === undefined ? {} : { meta },
      ...doc.db === undefined ? {} : { db: { views: doc.db.views, schema: doc.db.schema } },
    }
    if (scope === 'space') {
      const outcome = await commands.run('saveDocTemplate', { title, body: bodyText, ...asJson(extra) })
      report(outcome, t('tpl.saved', { title }))
      if (!outcome.ok) return
    } else {
      setCustomTemplates([...getCustomTemplates(), { id: `tpl-${Date.now()}`, title, scope, body: bodyText, isDefault: false, used: 0, ...extra }])
      report({ ok: true, value: null }, t('tpl.saved', { title }))
    }
    onClose()
  }
  return (
    <Dialog
      title={t('tpl.saveTitle')}
      description={t('tpl.saveDesc')}
      size="sm"
      onClose={onClose}
      closeLabel={t('close')}
      onSubmit={() => { void save() }}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" onClick={() => { void save() }}>{t('tpl.saveAction')}</Button></>}
    >
      <SettingRow
        label={t('tpl.name')}
        {...(touched && problem !== null ? { error: t(problem) } : {})}
        control={<QuietField autoFocus value={name} maxLength={90} invalid={touched && problem !== null} onChange={(value) => { setName(value); setTouched(true) }} label={t('tpl.name')} width={220} />}
      />
      <SettingRow
        label={t('tpl.scope')}
        control={
          <Segmented
            value={scope}
            onChange={setScope}
            aria-label={t('tpl.scope')}
            items={[
              { id: 'space', label: t('tpl.scopeSpace') },
              { id: 'mine', label: t('tpl.scopeMine') },
            ]}
          />
        }
      />
    </Dialog>
  )
}

/**
 * Manage templates: rename, default for new pages, scope, and delete. Templates of this browser stay here until shared.
 * @param props - dialog callbacks.
 * @returns the dialog.
 */
export function ManageTemplatesDialog({ t, commands, people, report, onClose }: DialogProps): ReactNode {
  const local = useCustomTemplates()
  const rows = commands.source.getSnapshot().templates
  const list = allTemplates(rows, local)
  const [renaming, setRenaming] = useState<{ readonly id: string; readonly value: string } | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const problem = renaming === null ? null : templateNameProblem(renaming.value, list.filter(tpl => tpl.id !== renaming.id).map(tpl => tpl.title))
  const target = list.find(tpl => tpl.id === deleting)
  /** A template of this browser belongs to the viewer. */
  const ownerName = (id: string): string | undefined => {
    const by = rows.find(row => row.id === id)?.createdBy
    return (by === undefined ? people.find(person => person.self) : people.find(person => person.id === by))?.name
  }
  const patchLocal = (id: string, change: Partial<CustomTemplate>): void => { setCustomTemplates(local.map(tpl => (tpl.id === id ? { ...tpl, ...change } : tpl))) }
  /** Write a changed Space template from the revision this dialog shows. */
  const saveShared = async (row: DocTemplateEntity, change: { readonly title?: string; readonly isDefault?: boolean }): Promise<void> => {
    report(await commands.run('saveDocTemplate', { id: row.id, expectedRev: row.rev, title: row.title, body: row.body, ...change }))
  }
  const rename = (tpl: CustomTemplate, title: string): void => {
    const row = rows.find(item => item.id === tpl.id)
    if (row === undefined) patchLocal(tpl.id, { title })
    else void saveShared(row, { title })
  }
  const toggleDefault = (tpl: CustomTemplate): void => {
    setCustomTemplates(local.map(item => ({ ...item, isDefault: item.id === tpl.id && !tpl.isDefault })))
    // Setting a Space default is one write: the Host unsets the others.
    const own = rows.find(row => row.id === tpl.id)
    if (own !== undefined) void saveShared(own, { isDefault: !own.isDefault })
    else if (!tpl.isDefault) for (const row of rows) if (row.isDefault) void saveShared(row, { isDefault: false })
  }
  /** Move a template between this browser and the Space. A refused Host action leaves both sides as they were. */
  const moveScope = async (tpl: CustomTemplate): Promise<void> => {
    const extra = { ...tpl.meta === undefined ? {} : { meta: tpl.meta }, ...tpl.db === undefined ? {} : { db: tpl.db } }
    if (tpl.shared === true) {
      // Delete first: a member who may not delete the Space template gets no copy.
      const deleted = await commands.run('deleteDocTemplate', { id: tpl.id })
      report(deleted)
      if (deleted.ok) setCustomTemplates([...local, { id: `tpl-${Date.now()}`, title: tpl.title, scope: 'mine', body: tpl.body, isDefault: false, used: tpl.used, ...extra }])
      return
    }
    const outcome = await commands.run('saveDocTemplate', { title: tpl.title, body: tpl.body, ...asJson(extra) })
    report(outcome)
    if (outcome.ok) setCustomTemplates(local.filter(item => item.id !== tpl.id))
  }
  const remove = async (tpl: CustomTemplate): Promise<void> => {
    setDeleting(null)
    if (tpl.shared !== true) {
      setCustomTemplates(local.filter(item => item.id !== tpl.id))
      report({ ok: true, value: null }, t('tpl.deleted'))
      return
    }
    report(await commands.run('deleteDocTemplate', { id: tpl.id }), t('tpl.deleted'))
  }
  return (
    <Dialog
      title={t('tpl.manageTitle')}
      description={t('tpl.manageDesc')}
      size="lg"
      onClose={onClose}
      closeLabel={t('close')}
      footer={<><span className={css.grow} /><Button variant="ghost" onClick={onClose}>{t('done')}</Button></>}
    >
      {list.length === 0 ? (
        <EmptyState compact illustration="docs" title={t('tpl.emptyTitle')} body={t('tpl.emptyDesc')} />
      ) : (
        <div role="list">
          {list.map(tpl => (renaming?.id === tpl.id ? (
            <SettingRow
              key={tpl.id}
              layout="stacked"
              label={t('tpl.name')}
              {...(problem === null ? {} : { error: t(problem) })}
              control={<span className={css.tplRename}>
                <QuietField autoFocus size="sm" value={renaming.value} invalid={problem !== null} label={t('tpl.name')} width={220} onChange={(value) => { setRenaming({ id: tpl.id, value }) }} />
                <Button size="xs" variant="ghost" onClick={() => { setRenaming(null) }}>{t('cancel')}</Button>
                <Button size="xs" variant="primary" disabled={problem !== null} onClick={() => { rename(tpl, renaming.value.trim()); setRenaming(null) }}>{t('tpl.rename.save')}</Button>
              </span>}
            />
          ) : (
            <div key={tpl.id} role="listitem" className={css.tplRow}>
              <span className={css.tplIcon}><FileText size={16} /></span>
              <span className={css.tplText}>
                <span className={css.tplTitle}>{tpl.title}{tpl.isDefault ? <> <Badge v="accent">{t('tpl.default')}</Badge></> : null}</span>
                <span className={css.tplMeta}>{[t(scopeKey(tpl) === 'tpl.scopeSpace' ? 'tpl.scopeShort' : scopeKey(tpl)), ownerName(tpl.id), t('tpl.used', { count: tpl.used })].filter(Boolean).join(' · ')}</span>
              </span>
              <Menu align="end" label={tpl.title}
                trigger={p => <IconButton ref={p.ref} icon={Ellipsis} label={t('tpl.actions')} aria-haspopup="menu" aria-expanded={p.open} onClick={p.onClick} />}
                items={[
                  { id: 'rename', label: t('tpl.rename'), onSelect: () => { setRenaming({ id: tpl.id, value: tpl.title }) } },
                  { id: 'default', label: t(tpl.isDefault ? 'tpl.unsetDefault' : 'tpl.setDefault'), onSelect: () => { toggleDefault(tpl) } },
                  { id: 'scope', label: t(tpl.shared === true ? 'tpl.makePrivate' : 'tpl.share'), onSelect: () => { void moveScope(tpl) } },
                  { type: 'sep' },
                  { id: 'delete', label: t('tpl.delete'), danger: true, onSelect: () => { setDeleting(tpl.id) } },
                ]} />
            </div>
          )))}
        </div>
      )}
      {target === undefined ? null : (
        <ConfirmDialog
          title={t('tpl.deleteTitle', { title: target.title })}
          confirmLabel={t('tpl.deleteConfirm')}
          {...cancel(t)}
          onClose={() => { setDeleting(null) }}
          onConfirm={() => { void remove(target) }}
        >
          {t('tpl.deleteBody', { count: target.used })}
        </ConfirmDialog>
      )}
    </Dialog>
  )
}

/**
 * Trigger a client-side file download for a text payload.
 * @param filename - Suggested file name for the browser download.
 * @param content - UTF-8 text content to download.
 * @param mime - MIME type for the Blob (for example `text/csv;charset=utf-8`).
 */
export function downloadDoc(filename: string, content: BlobPart, mime: string): void {
  if (typeof URL === 'undefined' || typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return
  const extMatch = /^(.*)\.([A-Za-z0-9]{1,10})$/u.exec(filename.trim())
  const safeDownloadName = extMatch
    ? `${safeFileName(extMatch[1] ?? '')}.${extMatch[2]}`
    : safeFileName(filename)
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = safeDownloadName
  link.click()
  URL.revokeObjectURL(url)
}

/**
 * Import (.md / .csv) and Export (.md / .html) dialog.
 * @param props - open doc (null offers import at the top level only), current body text, and callbacks.
 * @returns the dialog.
 */
export function ImportExportDialog({
  t, commands, docs, people, doc, bodyText, report, onClose, onOpen,
}: DialogProps & { readonly doc: DocEntity | null; readonly bodyText: string; readonly onOpen: (id: string) => void }): ReactNode {
  const [tab, setTab] = useState<'import' | 'export'>('import')
  const [format, setFormat] = useState<'md' | 'html'>('md')
  const [problem, setProblem] = useState<DocsKey | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const handleFile = async (file: File | null): Promise<void> => {
    if (file === null) return
    setProblem(null)
    const baseName = file.name.replace(/^.*[/\\]/u, '')
    if (!/\.(md|markdown|txt|csv)$/iu.test(baseName)) { setProblem('impexp.unsupported'); return }
    if (file.size > IMPORT_LIMIT) { setProblem('impexp.tooLarge'); return }
    let text: string
    try { text = (await file.text()).replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n') }
    catch (_unreadable) {
      // The browser refuses a file that was moved or deleted after it was chosen.
      setProblem('impexp.unreadable')
      return
    }
    const title = baseName.replace(/\.[^.]+$/u, '') || t('title.untitled')
    const lookups = buildCellLookups(t, people, docs)
    const csvBundle = /\.csv$/iu.test(baseName) ? parseCsvBundle(text, DEFAULT_SCHEMA, t('title.untitled'), true, lookups) : null
    if (csvBundle !== null && csvBundle.rows.length === 0) { setProblem('db.csvInvalid'); return }
    const created = await commands.run(
      'createDoc',
      csvBundle === null
        ? { title, parent: doc?.parent ?? null, kind: 'page', text }
        : { title, parent: doc?.parent ?? null, kind: 'db' },
    )
    if (!created.ok) { report(created); return }
    const id = (created.value as { readonly id: string }).id
    if (csvBundle !== null && csvBundle.addedColumns.length > 0) {
      await commands.run('saveDbViews', asJson({ docId: id, schema: [...DEFAULT_SCHEMA, ...csvBundle.addedColumns] }))
    }
    const filled = csvBundle === null ? created : await commands.run('importDbCsv', { docId: id, rows: csvBundle.rows })
    report(filled, t('impexp.imported', { title }))
    onOpen(id)
    onClose()
  }

  const exporting = useRef(false)
  const doExport = async (): Promise<void> => {
    if (doc === null || exporting.current) return
    exporting.current = true
    const slug = safeFileName(doc.title.toLowerCase()).replace(/^file$/u, 'document')
    let missing: boolean
    try {
      const titleOf = (id: string): string | undefined => docs.find(item => item.id === id)?.title
      const wanted = assetIds(bodyText)
      const read = await Promise.all(wanted.map(id => commands.getDocAsset(id)))
      const packed = packAssets(bodyText, read.flatMap(asset => asset?.dataUrl === undefined ? [] : [{ id: asset.id, name: asset.name, dataUrl: asset.dataUrl }]))
      if (format === 'html') {
        downloadDoc(`${slug}.html`, embedAssets(pageHtml(doc.title, packed.body, titleOf), packed.files), 'text/html;charset=utf-8')
      } else {
        const markdown = `# ${doc.title}\n\n${portableMarkdown(packed.body, titleOf)}`
        if (packed.files.size === 0) downloadDoc(`${slug}.md`, markdown, 'text/markdown;charset=utf-8')
        else {
          const entries: Record<string, Uint8Array> = { [`${slug}.md`]: strToU8(markdown) }
          for (const [path, asset] of packed.files) {
            const bytes = atob(asset.dataUrl.slice(asset.dataUrl.indexOf(',') + 1))
            entries[path] = Uint8Array.from(bytes, char => char.charCodeAt(0))
          }
          downloadDoc(`${slug}.zip`, new Uint8Array(zipSync(entries, { level: 0 })), 'application/zip')
        }
      }
      missing = packed.files.size < wanted.length
    } finally {
      exporting.current = false
    }
    if (missing) report({ ok: false, key: 'impexp.filesMissing' })
    else report({ ok: true, value: null }, t('impexp.exported', { format: format.toUpperCase() }))
    onClose()
  }

  return (
    <Dialog
      title={tab === 'import' ? t('impexp.importTitle') : t('impexp.exportTitle')}
      size="md"
      {...(tab === 'export' ? { onSubmit: () => { void doExport() } } : {})}
      {...(doc === null ? {} : {
        tabs: {
          label: t('menu.importExport'),
          value: tab,
          onChange: (next: string) => { setTab(next === 'import' ? 'import' : 'export') },
          items: [{ id: 'import', label: t('impexp.import') }, { id: 'export', label: t('impexp.export') }],
        },
      })}
      onClose={onClose}
      closeLabel={t('close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('close')}</Button>
          {tab === 'export' && <Button variant="primary" kbd="⌘↵" icon={<Download size={14} />} onClick={() => { void doExport() }}>{t('impexp.exportAction')}</Button>}
        </>
      }
    >
      {tab === 'import' ? (
        <>
          <input ref={fileInput} type="file" accept=".md,.markdown,.csv,.txt" hidden aria-label={t('impexp.chooseFile')}
            onChange={(e) => { void handleFile(e.target.files?.[0] ?? null); e.target.value = '' }} />
          <button type="button" className={css.drop} onDragOver={(e) => { e.preventDefault() }}
            onDrop={(e) => { e.preventDefault(); void handleFile(e.dataTransfer.files[0] ?? null) }}
            onClick={() => { fileInput.current?.click() }}>
            <Upload size={20} />
            <span className={css.dropTitle}>{t('impexp.drop')}</span>
            <span className={css.caption}>{t('impexp.chooseHint')}</span>
          </button>
          {problem === null ? null : <p className={css.dropError} role="alert">{t(problem)}</p>}
        </>
      ) : (
        <>
          <SettingRow
            label={t('impexp.format')}
            control={
              <Segmented
                value={format}
                onChange={setFormat}
                aria-label={t('impexp.format')}
                items={[
                  { id: 'md', label: t('impexp.format.md') },
                  { id: 'html', label: t('impexp.format.html') },
                ]}
              />
            }
          />
          <p className={css.caption}>{t('impexp.exportHint')}</p>
        </>
      )}
    </Dialog>
  )
}

/** Destination row of the move dialog. */
function Destination({ row, own, chosen, onChoose, t }: { readonly row: { readonly node: TreeNode; readonly depth: number }; readonly own: ReadonlySet<string>; readonly chosen: string | null; readonly onChoose: (id: string) => void; readonly t: DocsT }): ReactNode {
  const bad = own.has(row.node.doc.id)
  const active = chosen === row.node.doc.id
  return (
    <button type="button" role="option" aria-selected={active} aria-disabled={bad} disabled={bad} className={css.dest} data-active={active || undefined}
      style={{ paddingLeft: 8 + row.depth * 16 }} onClick={() => { onChoose(row.node.doc.id) }}>
      {row.node.children.length > 0 && row.node.doc.icon === undefined ? <Folder size={16} /> : docIcon(row.node.doc, 16)}
      <span className={css.grow}>{row.node.doc.title}</span>{bad ? <span className={css.caption}>{t('move.self')}</span> : null}
    </button>
  )
}

/**
 * Destination picker for moving a page. A page cannot move into itself or its own sub-pages.
 * @param props - moved doc and commands.
 * @returns the dialog.
 */
export function MoveDialog({ t, commands, docs, doc, report, onClose }: DialogProps & { readonly doc: DocEntity }): ReactNode {
  const [query, setQuery] = useState('')
  const [dest, setDest] = useState<{ readonly id: string | null } | null>(null)
  const all = flatten(buildTree(docs, { stopAtDatabase: true }))
  const own = new Set([doc.id as string, ...descendantsOf(docs, doc.id)])
  const options = all.filter(row => row.node.doc.kind !== 'db' && row.node.doc.title.toLowerCase().includes(query.toLowerCase()))
  const move = async (parent: string | null): Promise<void> => {
    const outcome = await commands.run('moveDoc', { id: doc.id, parent })
    report(outcome, t('move.done', { title: options.find(row => row.node.doc.id === parent)?.node.doc.title ?? t('new.top') }))
    onClose()
  }
  return (
    <Dialog title={t('move.title', { title: doc.title })} size="sm" onClose={onClose} closeLabel={t('close')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>{dest === null
        ? <Button variant="primary" disabled>{t('move.action')}</Button>
        : <Button variant="primary" onClick={() => { void move(dest.id) }}>{t('move.action')}</Button>}</>}>
      <QuietField autoFocus value={query} onChange={setQuery} placeholder={t('move.search')} label={t('move.search')} width="100%" />
      <div className={css.destList} role="listbox" aria-label={t('move.search')}>
        {options.map(row => <Destination key={row.node.doc.id} row={row} own={own} chosen={dest?.id ?? null} onChoose={(id) => { setDest({ id }) }} t={t} />)}
        {query === '' ? <button type="button" role="option" aria-selected={dest?.id === null} className={css.dest} data-active={dest?.id === null || undefined} onClick={() => { setDest({ id: null }) }}>
          <I icon={IconFolderOpenOutlineRegular} /><span className={css.grow}>{t('new.top')}</span></button> : null}
        {options.length === 0 ? <p className={css.caption}>{t('move.none')}</p> : null}
      </div>
    </Dialog>
  )
}

/**
 * Confirmation for moving a page to trash, listing the sub-pages that go with it and the pages that link to it.
 * @param props - deleted doc and commands.
 * @returns the dialog.
 */
export function DeleteDialog({ t, lang, commands, docs, doc, report, onClose, onDone }: DialogProps & { readonly doc: DocEntity; readonly onDone: (id: string) => void }): ReactNode {
  const sub = descendantsOf(docs, doc.id).length
  const links = backlinksOf(docs, doc.id)
  const remove = async (): Promise<void> => {
    const outcome = await commands.run('deleteDoc', { id: doc.id })
    report(outcome, t('delete.done', { title: doc.title }))
    if (outcome.ok) onDone(doc.id)
    onClose()
  }
  return (
    <ConfirmDialog title={t('delete.title', { title: doc.title })} confirmLabel={t('delete.confirm')} {...cancel(t)} onClose={onClose} onConfirm={() => { void remove() }}>
      <ul className={css.consequences}>
        <li>{t('delete.trash')}</li>
        {sub > 0 ? <li>{t('delete.sub', { count: sub })}</li> : null}
        <li>{links.length > 0 ? t('delete.links', { count: links.length, titles: links.map(link => link.title).join(lang.startsWith('zh') ? '、' : ', ') }) : t('delete.noLinks')}</li>
        {doc.agent === undefined ? null : <li>{t('delete.agent')}</li>}
        {doc.kind === 'db' ? <li>{t('delete.db')}</li> : null}
      </ul>
    </ConfirmDialog>
  )
}

/** How long ago a page was deleted, in whole days. */
function deletedAgo(t: DocsT, elapsed: number): string {
  const days = Math.round(elapsed / 86_400_000)
  return days < 1 ? t('trash.justDeleted') : t('trash.daysAgo', { days })
}

/**
 * Trash: restore, delete forever with confirmation, search, and the empty state. Each row is a page deleted on its own or the
 * top of a deleted sub-tree.
 * @param props - docs, commands, and people.
 * @returns the dialog.
 */
export function TrashDialog({ t, now, commands, docs, people, report, onClose }: DialogProps): ReactNode {
  const [query, setQuery] = useState('')
  const [by, setBy] = useState<'all' | 'agents'>('all')
  const [asking, setAsking] = useState<DocEntity | 'all' | null>(null)
  const trashed = docs.filter(doc => doc.trashed === true)
  // Newest deletion first.
  const roots = trashed.filter(doc => doc.trashedWith === doc.id).toSorted((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0))
  const titleOf = (id: string | null): DocEntity | undefined => trashed.find(doc => doc.id === id)
  const orphan = (doc: DocEntity): boolean => doc.parent !== null && titleOf(doc.parent) !== undefined
  const shown = roots.filter(doc => doc.title.toLowerCase().includes(query.toLowerCase())
    && (by === 'all' || personOf(people, doc.trashedBy ?? doc.by ?? '').kind === 'agent'))
  const restore = async (doc: DocEntity): Promise<void> => {
    if (orphan(doc)) report(await commands.run('moveDoc', { id: doc.id, parent: null }))
    report(await commands.run('restoreDoc', { id: doc.id }), orphan(doc) ? t('trash.restoredTop', { title: doc.title }) : t('trash.restored', { title: doc.title }))
  }
  const forever = async (ids: readonly string[]): Promise<void> => {
    for (const id of ids) report(await commands.run('purgeDoc', { id }), t('trash.purged'))
    setAsking(null)
  }
  return (
    <Dialog title={t('trash.title')} description={t('trash.desc')} size="md" onClose={onClose} closeLabel={t('close')}
      footer={<><Button variant="ghost" className={css.footStart} disabled={roots.length === 0} onClick={() => { setAsking('all') }}>{t('trash.empty.action')}</Button><span className={css.grow} /><Button variant="ghost" onClick={onClose}>{t('done')}</Button></>}>
      {roots.length === 0
        ? <EmptyState compact illustration="trash" title={t('trash.empty.title')} body={t('trash.empty.desc')} />
        : <>
          <div className={css.trashBar}>
            <div className={css.trashSearch}>
              <QuietField value={query} onChange={setQuery} placeholder={t('trash.search')} label={t('trash.search')} width="100%" />
            </div>
            <Segmented value={by} onChange={setBy} aria-label={t('trash.filter')} items={[{ id: 'all', label: t('trash.all') }, { id: 'agents', label: t('trash.agents') }]} />
          </div>
          <div role="list">
            {shown.length === 0 ? <p className={css.caption}>{t('trash.none')}</p> : null}
            {shown.map((doc) => {
              const from = doc.parent === null ? undefined : docs.find(other => other.id === doc.parent)
              const person = personOf(people, doc.trashedBy ?? doc.by ?? '')
              const holdsPages = doc.kind === 'folder' || (doc.kind === 'page' && docs.some(other => other.parent === doc.id))
              return <div key={doc.id} role="listitem" className={css.trashRow}>
                <span className={css.dim}>{holdsPages && doc.icon === undefined ? <Folder size={16} aria-hidden /> : docIcon(doc, 16)}</span>
                <div className={css.trashText}><span className={css.trunc}>{doc.title}</span>
                  <span className={`${css.caption} ${css.trunc}`}>{from === undefined ? t('trash.fromTop') : t(orphan(doc) ? 'trash.fromDeleted' : 'trash.from', { title: from.title })}
                    {doc.trashedAt === undefined ? '' : ` · ${deletedAgo(t, now - doc.trashedAt)}`}</span></div>
                {doc.trashedBy === undefined && doc.by === undefined
                  ? null
                  : <PersonAvatar id={person.id} kind={person.kind} name={person.name} avatar={person.avatar} size={20} presence />}
                <Button variant="ghost" size="sm" icon={<RotateCcw size={14} />} onClick={() => { void restore(doc) }}>{orphan(doc) ? t('trash.restoreTop') : t('trash.restore')}</Button>
                <kit.IconButton icon={IconTrashOutlineRegular} label={t('trash.forever')} onClick={() => { setAsking(doc) }} />
              </div>
            })}
          </div>
        </>}
      {asking !== null
        ? <ConfirmDialog title={asking === 'all' ? t('trash.confirmAll', { count: roots.length }) : t('trash.confirmOne', { title: asking.title })} confirmLabel={t('trash.forever')} {...cancel(t)}
          onClose={() => { setAsking(null) }} onConfirm={() => { void forever(asking === 'all' ? roots.map(doc => doc.id) : [asking.id]) }}>{t('trash.irreversible')}</ConfirmDialog>
        : null}
    </Dialog>
  )
}
