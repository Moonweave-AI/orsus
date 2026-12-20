/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Dialogs over the Docs page: share (canonical PersonPicker/PersonAvatar), new page/templates, save/manage templates, history, import/export, move, delete, and trash. */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Download, FileText, History, RotateCcw, Trash2, Upload } from 'lucide-react'
import {
  Button, ConfirmDialog, CreateDialog, Dialog, IconChevronRightOutlineRegular, IconCopyOutlineRegular, IconDatabaseOutlineRegular,
  IconFolderOpenOutlineRegular, IconListPenOutlineRegular, IconRefreshOutlineRegular, IconTrashOutlineRegular, PropertyPill, QuietField,
  SettingRow, SettingsDialog, kit, EmptyState,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { DocsController, Outcome } from './controller.ts'
import type { DocsT } from './locales.ts'
import { ago, personOf } from './people.ts'
import { backlinksOf, buildTree, descendantsOf, docIcon, flatten, type TreeNode } from './tree.ts'
import type { DocEntity, DocRevision, Person } from './types.ts'
import css from './Docs.module.css'

const { Badge, I, Menu, PersonAvatar, PersonPicker, Segmented, SelectMenu } = kit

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

/** Custom page template saved by a member. */
export interface CustomTemplate {
  readonly id: string
  readonly title: string
  readonly scope: 'space' | 'mine'
  readonly body: string
}

let customTemplates: readonly CustomTemplate[] = []
const templateListeners = new Set<() => void>()
function setCustomTemplates(next: readonly CustomTemplate[]): void {
  customTemplates = next
  for (const listener of templateListeners) listener()
}

/**
 * Read the saved custom templates currently registered in this session.
 * @returns custom templates list.
 */
export function getCustomTemplates(): readonly CustomTemplate[] {
  return customTemplates
}

function useCustomTemplates(): readonly CustomTemplate[] {
  return useSyncExternalStore(
    (listener) => { templateListeners.add(listener); return () => { templateListeners.delete(listener) } },
    () => customTemplates,
  )
}

const cancel = (t: DocsT): { cancelLabel: string; closeLabel: string } => ({ cancelLabel: t('cancel'), closeLabel: t('close') })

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
      trigger={p => <button ref={p.ref} type="button" className={css.roleButton} aria-expanded={p.open} aria-haspopup="menu" onClick={p.onClick}>
        {t(value === 'edit' ? 'role.canEdit' : 'role.canView')}<I icon={IconChevronRightOutlineRegular} size={12} /></button>}
      items={[
        { id: 'edit', label: t('role.canEdit'), checked: value === 'edit', onSelect: () => { onChange('edit') } },
        { id: 'comment', label: t('role.canComment'), onSelect: () => { onChange('view') } },
        { id: 'view', label: t('role.canView'), checked: value === 'view', onSelect: () => { onChange('view') } },
        { type: 'sep' }, { id: 'remove', label: t('share.remove'), danger: true, onSelect: onRemove },
      ]} />
  )
}

/**
 * Share dialog: people and agents with access via canonical {@link PersonPicker} & {@link PersonAvatar},
 * Copy link, Can comment, and interactive General access & Public link.
 * @param props - doc, commands, and people.
 * @returns the dialog.
 */
export function ShareDialog({ t, commands, doc, people, report, onClose }: DialogProps & { readonly doc: DocEntity }): ReactNode {
  const [general, setGeneral] = useState<'restricted' | 'workspace' | 'link'>('workspace')
  const [linkRole, setLinkRole] = useState<'view' | 'comment'>('view')
  const owner = doc.by === undefined ? undefined : personOf(people, doc.by)
  const shareCandidates: readonly kit.PersonPickerItem[] = people
    .filter(person => person.id !== doc.by && !doc.shares.some(share => share.who === person.id))
    .map(person => ({
      id: person.id,
      name: person.name,
      kind: person.kind,
      ...(person.avatar === undefined ? {} : { avatar: person.avatar }),
      ...(person.online === undefined ? {} : { online: person.online }),
    }))
  const share = async (who: string, role: 'edit' | 'view'): Promise<void> => { report(await commands.run('shareDoc', { doc: doc.id, who, role })) }
  const copyLink = (): void => {
    const url = typeof window === 'undefined' ? doc.id : `${window.location.origin}${window.location.pathname}#/docs/${doc.id}`
    void (navigator as { readonly clipboard?: Clipboard }).clipboard?.writeText(url).catch(() => undefined)
    report({ ok: true, value: null }, t('share.copied'))
  }
  return (
    <SettingsDialog title={t('share.title', { title: doc.title })} size="md" onClose={onClose} closeLabel={t('close')}
      footer={<><Button variant="ghost" icon={<IconCopyOutlineRegular size={14} />} onClick={copyLink}>{t('share.copyLink')}</Button><span className={css.grow} /><Button variant="primary" onClick={onClose}>{t('done')}</Button></>}>
      <PersonPicker
        people={shareCandidates}
        value={null}
        onChange={(who) => { if (who !== null) void share(who, 'view') }}
        placeholder={t('share.add')}
        searchPlaceholder={t('share.add')}
        emptyLabel={t('share.noMatch')}
        ariaLabel={t('share.add')}
        agentBadgeLabel={t('person.agent')}
        matchWidth
      />
      {owner === undefined ? null : <SettingRow
        leading={<PersonAvatar id={owner.id} kind={owner.kind} name={owner.name} avatar={owner.avatar} online={owner.online} size={24} />}
        label={<>{owner.name}{owner.self ? <span className={css.dim}> {t('share.you')}</span> : null}</>}
        control={<span className={css.caption}>{t('role.owner')}</span>} />}
      {doc.shares.map((entry) => {
        const person = personOf(people, entry.who)
        return <SettingRow key={entry.who}
          leading={<PersonAvatar id={person.id} kind={person.kind} name={person.name} avatar={person.avatar} online={person.online} size={24} />}
          label={person.name}
          desc={person.kind === 'agent' ? t('share.agentNote') : undefined}
          control={<RoleMenu t={t} value={entry.role} onChange={(role) => { void share(entry.who, role) }}
            onRemove={() => { void commands.run('unshareDoc', { doc: doc.id, who: entry.who }).then((outcome) => { report(outcome, t('share.removed', { name: person.name })) }) }} />} />
      })}
      <SettingRow label={t('share.inherit')} desc={t('share.inherit.desc')} />
      <SettingRow
        label={t('share.general')}
        desc={t('share.general.desc')}
        control={
          <SelectMenu<'restricted' | 'workspace' | 'link'>
            quiet
            matchWidth={false}
            ariaLabel={t('share.general')}
            value={general}
            onChange={setGeneral}
            options={[
              { id: 'restricted', label: t('share.restricted') },
              { id: 'workspace', label: t('share.workspace') },
              { id: 'link', label: t('share.publicLink') },
            ]}
          />
        }
      />
      {general === 'link' && (
        <>
          <SettingRow
            label={t('share.linkRole')}
            desc={t('share.link.desc')}
            control={
              <Segmented
                variant="light"
                value={linkRole}
                onChange={setLinkRole}
                aria-label={t('share.linkRole')}
                items={[
                  { id: 'view', label: t('role.canView') },
                  { id: 'comment', label: t('role.canComment') },
                ]}
              />
            }
          />
          <SettingRow
            label={t('share.link')}
            control={
              <Button variant="ghost" size="sm" onClick={() => { setGeneral('workspace'); report({ ok: true, value: null }, t('share.revoked')) }}>
                {t('share.revokeLink')}
              </Button>
            }
          />
        </>
      )}
    </SettingsDialog>
  )
}

/** Built-in document template identifiers. */
export type BuiltinTemplateId = 'blank' | 'meeting' | 'brief' | 'runbook' | 'decision' | 'db' | 'checklist'

const STARTERS: readonly { readonly id: BuiltinTemplateId; readonly icon: typeof IconListPenOutlineRegular }[] = [
  { id: 'blank', icon: IconListPenOutlineRegular },
  { id: 'meeting', icon: IconListPenOutlineRegular },
  { id: 'brief', icon: IconListPenOutlineRegular },
  { id: 'runbook', icon: IconListPenOutlineRegular },
  { id: 'decision', icon: IconListPenOutlineRegular },
  { id: 'db', icon: IconDatabaseOutlineRegular },
  { id: 'checklist', icon: IconListPenOutlineRegular },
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
export function TemplatesDialog({ t, commands, docs, parent, report, onClose, onOpen }: DialogProps & { readonly parent: DocEntity | null; readonly onOpen: (id: string) => void }): ReactNode {
  const custom = useCustomTemplates()
  const [choice, setChoice] = useState<string>('blank')
  const [title, setTitle] = useState('')
  const [desc, setDesc] = useState('')
  const parentId = parent?.id ?? null
  const siblings = docs.filter(doc => doc.trashed !== true && doc.parent === parentId).map(doc => doc.title.toLowerCase())
  const dup = title.trim() !== '' && siblings.includes(title.trim().toLowerCase())
  const create = async (): Promise<void> => {
    const base = title.trim() === '' ? t('title.untitled') : title.trim()
    const isDb = choice === 'db'
    const outcome = await commands.run('createDoc', { title: dup ? `${base} (2)` : base, parent: parentId, kind: isDb ? 'db' : 'page' })
    report(outcome)
    if (outcome.ok) {
      const id = (outcome.value as { readonly id: string }).id
      if (!isDb) {
        const customMatch = custom.find(tpl => tpl.id === choice)
        const baseBody = customMatch !== undefined ? customMatch.body : templateBody(choice as BuiltinTemplateId, t)
        const trimmedDesc = desc.trim()
        const fullBody = trimmedDesc === '' ? baseBody : baseBody === '' ? `${trimmedDesc}\n` : `${trimmedDesc}\n\n${baseBody}`
        if (fullBody !== '') await commands.run('writeDoc', { id, text: fullBody })
      }
      onOpen(id)
    }
    onClose()
  }
  const activeCustom = custom.find(tpl => tpl.id === choice)
  const descKey = (`new.${choice}.desc`) as 'new.blank.desc' | 'new.db.desc' | 'new.meeting.desc' | 'new.brief.desc' | 'new.runbook.desc' | 'new.decision.desc' | 'new.checklist.desc'
  const choiceDesc = activeCustom !== undefined
    ? t(activeCustom.scope === 'space' ? 'tpl.scopeSpace' : 'tpl.scopeMine')
    : t(descKey)
  return (
    <CreateDialog heading={t('new.title')} context={<PropertyPill label={t('new.location')} icon={<I icon={IconFolderOpenOutlineRegular} size={14} />}>{parent?.title ?? t('new.top')}</PropertyPill>}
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
      <p className={css.caption} role="status">{choiceDesc}{dup ? ` · ${t('new.dup', { title: title.trim() })}` : ''}</p>
    </CreateDialog>
  )
}

/**
 * Save the current page body as a reusable custom template.
 * @param props - doc, current body text, and dialog callbacks.
 * @returns the dialog.
 */
export function SaveTemplateDialog({ t, doc, bodyText, report, onClose }: DialogProps & { readonly doc: DocEntity; readonly bodyText: string }): ReactNode {
  const [name, setName] = useState(doc.title)
  const [scope, setScope] = useState<'space' | 'mine'>('space')
  const save = (): void => {
    const trimmed = name.trim()
    if (trimmed === '') return
    setCustomTemplates([...customTemplates, { id: `tpl-${Date.now()}`, title: trimmed, scope, body: bodyText }])
    report({ ok: true, value: null }, t('tpl.saved', { title: trimmed }))
    onClose()
  }
  return (
    <Dialog
      title={t('tpl.saveTitle')}
      description={t('tpl.saveDesc')}
      size="sm"
      onClose={onClose}
      closeLabel={t('close')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" disabled={name.trim() === ''} onClick={save}>{t('tpl.saveAction')}</Button></>}
    >
      <SettingRow label={t('tpl.name')} control={<QuietField autoFocus value={name} onChange={setName} label={t('tpl.name')} width={200} />} />
      <SettingRow
        label={t('tpl.scope')}
        control={
          <Segmented
            variant="light"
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
 * Manage custom templates: list and delete templates.
 * @param props - dialog callbacks.
 * @returns the dialog.
 */
export function ManageTemplatesDialog({ t, report, onClose }: DialogProps): ReactNode {
  const list = useCustomTemplates()
  return (
    <Dialog
      title={t('tpl.manageTitle')}
      description={t('tpl.manageDesc')}
      size="md"
      onClose={onClose}
      closeLabel={t('close')}
      footer={<><span className={css.grow} /><Button variant="primary" onClick={onClose}>{t('done')}</Button></>}
    >
      {list.length === 0 ? (
        <EmptyState icon={<FileText size={20} />} title={t('tpl.emptyTitle')} body={t('tpl.emptyDesc')} />
      ) : (
        <div role="list">
          {list.map(tpl => (
            <SettingRow
              key={tpl.id}
              label={tpl.title}
              desc={t(tpl.scope === 'space' ? 'tpl.scopeSpace' : 'tpl.scopeMine')}
              control={
                <kit.IconButton
                  icon={Trash2}
                  size="xs"
                  label={t('tpl.delete')}
                  onClick={() => {
                    setCustomTemplates(customTemplates.filter(item => item.id !== tpl.id))
                    report({ ok: true, value: null }, t('tpl.deleted'))
                  }}
                />
              }
            />
          ))}
        </div>
      )}
    </Dialog>
  )
}

function lineDiff(prevText: string, nextText: string): readonly { readonly kind: 'add' | 'del'; readonly line: string }[] {
  const prevLines = prevText.split('\n')
  const nextLines = nextText.split('\n')
  const prevSet = new Set(prevLines)
  const nextSet = new Set(nextLines)
  const out: { readonly kind: 'add' | 'del'; readonly line: string }[] = []
  for (const line of prevLines) if (line.trim() !== '' && !nextSet.has(line)) out.push({ kind: 'del', line })
  for (const line of nextLines) if (line.trim() !== '' && !prevSet.has(line)) out.push({ kind: 'add', line })
  return out
}

/**
 * Version history dialog backed by `listDocRevisions` and `restoreDocRevision`.
 * @param props - doc, people, and commands.
 * @returns the dialog.
 */
export function HistoryDialog({ t, lang, now, commands, doc, people, report, onClose }: DialogProps & { readonly doc: DocEntity }): ReactNode {
  const [revisions, setRevisions] = useState<readonly DocRevision[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [filter, setFilter] = useState<'all' | 'named' | 'agents'>('all')

  useEffect(() => {
    let active = true
    void commands.run('listDocRevisions', { id: doc.id }).then((outcome) => {
      if (!active) return
      if (outcome.ok) {
        const list = (outcome.value as { readonly revisions?: readonly DocRevision[] } | null)?.revisions ?? []
        setRevisions(list)
        setSelectedId(list[0]?.id ?? null)
      } else {
        setRevisions([])
      }
    })
    return () => { active = false }
  }, [commands, doc.id])

  const all = revisions ?? []
  const filtered = all.filter((rev) => {
    if (filter === 'agents') return personOf(people, rev.authorId).kind === 'agent'
    if (filter === 'named') return rev.sequence === 1 || rev.current
    return true
  })
  const selected = filtered.find(rev => rev.id === selectedId) ?? filtered[0] ?? null
  const selectedIdx = selected === null ? -1 : all.findIndex(rev => rev.id === selected.id)
  const prior = selectedIdx >= 0 ? all[selectedIdx + 1] ?? null : null
  const diff = selected === null ? [] : lineDiff(prior?.text ?? '', selected.text)

  const restore = async (): Promise<void> => {
    if (selected === null || selected.current) return
    const outcome = await commands.run('restoreDocRevision', { id: doc.id, revisionId: selected.id })
    report(outcome, t('history.restored'))
    if (outcome.ok) {
      commands.reloadBody()
      onClose()
    }
  }

  return (
    <Dialog
      title={t('history.title', { title: doc.title })}
      description={t('history.desc')}
      size="lg"
      onClose={onClose}
      closeLabel={t('close')}
      footer={
        <>
          <Segmented
            variant="light"
            value={filter}
            onChange={setFilter}
            aria-label={t('menu.history')}
            items={[
              { id: 'all', label: t('history.all') },
              { id: 'named', label: t('history.named') },
              { id: 'agents', label: t('history.agents') },
            ]}
          />
          <span className={css.grow} />
          <Button variant="primary" onClick={onClose}>{t('done')}</Button>
        </>
      }
    >
      {revisions === null ? (
        <p className={css.caption}>{t('history.loading')}</p>
      ) : filtered.length === 0 ? (
        <EmptyState icon={<History size={20} />} title={t('history.emptyTitle')} body={t('history.emptyDesc')} />
      ) : (
        <div className={css.histGrid}>
          <div className={css.histList} role="listbox" aria-label={t('menu.history')}>
            {filtered.map((rev) => {
              const who = personOf(people, rev.authorId)
              return (
                <button
                  key={rev.id}
                  type="button"
                  role="option"
                  aria-selected={selected?.id === rev.id}
                  className={css.histRow}
                  onClick={() => { setSelectedId(rev.id) }}
                >
                  <PersonAvatar id={who.id} name={who.name} kind={who.kind} avatar={who.avatar} size={20} />
                  <span className={`${css.trashText} ${css.trunc}`}>
                    <span className={css.trunc}>{`${t('history.version', { seq: rev.sequence })}${rev.current ? ` · ${t('history.current')}` : ''}`}</span>
                    <span className={css.caption}>{`${who.name} · ${ago(lang, rev.createdAt, now)}`}</span>
                  </span>
                </button>
              )
            })}
          </div>
          {selected !== null && (
            <div className={css.histDetail}>
              <div className={css.row}>
                <span className={css.name}>{personOf(people, selected.authorId).name}</span>
                {personOf(people, selected.authorId).kind === 'agent' ? <Badge>{t('person.agent')}</Badge> : null}
                <span className={css.caption}>{ago(lang, selected.createdAt, now)}</span>
                <span className={css.grow} />
                <Button variant="outline" size="sm" icon={<RotateCcw size={14} />} disabled={selected.current} onClick={() => { void restore() }}>
                  {t('history.restore')}
                </Button>
              </div>
              <div className={css.diffBox}>
                {diff.length === 0 ? (
                  <span className={css.caption}>{t('history.noDiff')}</span>
                ) : diff.map((item, idx) => (
                  <div key={idx} className={css.diffLine} data-k={item.kind}>
                    <span>{item.kind === 'add' ? '+' : '−'}</span>
                    <span>{item.line}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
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
export function downloadDoc(filename: string, content: string, mime: string): void {
  if (typeof URL === 'undefined' || typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

/**
 * Import (.md / .csv) and Export (.md / .html) dialog.
 * @param props - doc, current body text, and callbacks.
 * @returns the dialog.
 */
export function ImportExportDialog({
  t, commands, doc, bodyText, report, onClose, onOpen,
}: DialogProps & { readonly doc: DocEntity; readonly bodyText: string; readonly onOpen: (id: string) => void }): ReactNode {
  const [tab, setTab] = useState<'import' | 'export'>('import')
  const [format, setFormat] = useState<'md' | 'html'>('md')

  const handleFile = async (file: File | null): Promise<void> => {
    if (file === null) return
    const text = await file.text()
    const baseTitle = file.name.replace(/\.(md|markdown|csv|txt)$/i, '') || t('title.untitled')
    if (file.name.toLowerCase().endsWith('.csv')) {
      const created = await commands.run('createDoc', { title: baseTitle, parent: doc.parent, kind: 'db' })
      report(created)
      if (created.ok) {
        const id = (created.value as { readonly id: string }).id
        const lines = text.replaceAll('\r\n', '\n').split('\n').map(l => l.trim()).filter(Boolean)
        const rows = lines.slice(1).map((line) => {
          const cols = line.split(',').map(c => c.trim().replace(/^"|"$/g, ''))
          return {
            title: cols[0] || t('title.untitled'),
            status: 'todo',
            owner: cols[2] ?? '',
            date: cols[3] ?? '',
            area: (cols[4] ?? '').split(';').map(s => s.trim()).filter(Boolean),
            risk: 'low',
            ...(cols[6] ? { note: cols[6] } : {}),
          }
        })
        if (rows.length > 0) await commands.run('importDbCsv', { docId: id, rows })
        report({ ok: true, value: null }, t('impexp.imported', { title: baseTitle }))
        onOpen(id)
        onClose()
      }
      return
    }
    const created = await commands.run('createDoc', { title: baseTitle, parent: doc.parent, kind: 'page' })
    report(created)
    if (created.ok) {
      const id = (created.value as { readonly id: string }).id
      await commands.run('writeDoc', { id, text })
      report({ ok: true, value: null }, t('impexp.imported', { title: baseTitle }))
      onOpen(id)
      onClose()
    }
  }

  const doExport = (): void => {
    const slug = doc.title.replace(/\s+/g, '-').toLowerCase() || 'document'
    if (format === 'html') {
      const escaped = bodyText.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>${doc.title}</title></head><body><h1>${doc.title}</h1><pre>${escaped}</pre></body></html>\n`
      downloadDoc(`${slug}.html`, html, 'text/html;charset=utf-8')
    } else {
      downloadDoc(`${slug}.md`, `# ${doc.title}\n\n${bodyText}`, 'text/markdown;charset=utf-8')
    }
    report({ ok: true, value: null }, t('impexp.exported', { format: format.toUpperCase() }))
    onClose()
  }

  return (
    <Dialog
      title={tab === 'import' ? t('impexp.importTitle') : t('impexp.exportTitle')}
      size="md"
      onClose={onClose}
      closeLabel={t('close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('close')}</Button>
          {tab === 'export' && <Button variant="primary" icon={<Download size={14} />} onClick={doExport}>{t('impexp.exportAction')}</Button>}
        </>
      }
    >
      <Segmented
        variant="light"
        value={tab}
        onChange={setTab}
        aria-label={t('menu.importExport')}
        items={[
          { id: 'import', label: t('impexp.import') },
          { id: 'export', label: t('impexp.export') },
        ]}
      />
      {tab === 'import' ? (
        <SettingRow
          label={t('impexp.chooseFile')}
          desc={t('impexp.chooseHint')}
          control={
            <label className={css.roleButton}>
              <Upload size={14} />
              <span>{t('impexp.import')}</span>
              <input
                type="file"
                accept=".md,.markdown,.csv,.txt"
                style={{ display: 'none' }}
                onChange={(e) => { void handleFile(e.target.files?.[0] ?? null) }}
              />
            </label>
          }
        />
      ) : (
        <SettingRow
          label={t('impexp.format')}
          control={
            <Segmented
              variant="light"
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
      {docIcon(row.node.doc, 14)}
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
  const all = flatten(buildTree(docs))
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
        {query === '' ? <button type="button" role="option" aria-selected={dest?.id === null} className={css.dest} data-active={dest?.id === null || undefined} onClick={() => { setDest({ id: null }) }}>
          <I icon={IconFolderOpenOutlineRegular} /><span className={css.grow}>{t('new.top')}</span></button> : null}
        {options.map(row => <Destination key={row.node.doc.id} row={row} own={own} chosen={dest?.id ?? null} onChoose={(id) => { setDest({ id }) }} t={t} />)}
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
export function DeleteDialog({ t, commands, docs, doc, report, onClose, onDone }: DialogProps & { readonly doc: DocEntity; readonly onDone: (id: string) => void }): ReactNode {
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
        <li>{links.length > 0 ? t('delete.links', { count: links.length, titles: links.map(link => link.title).join(', ') }) : t('delete.noLinks')}</li>
        {doc.agent === undefined ? null : <li>{t('delete.agent')}</li>}
        {doc.kind === 'db' ? <li>{t('delete.db')}</li> : null}
      </ul>
    </ConfirmDialog>
  )
}

/**
 * Trash: restore, delete forever with confirmation, search, and the empty state. Each row is a page deleted on its own or the
 * top of a deleted sub-tree.
 * @param props - docs, commands, and people.
 * @returns the dialog.
 */
export function TrashDialog({ t, lang, now, commands, docs, people, report, onClose }: DialogProps): ReactNode {
  const [query, setQuery] = useState('')
  const [by, setBy] = useState<'all' | 'agents'>('all')
  const [asking, setAsking] = useState<DocEntity | 'all' | null>(null)
  const trashed = docs.filter(doc => doc.trashed === true)
  const roots = trashed.filter(doc => doc.trashedWith === doc.id)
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
      footer={<><Button variant="ghost" disabled={roots.length === 0} onClick={() => { setAsking('all') }}>{t('trash.empty.action')}</Button><span className={css.grow} /><Button variant="primary" onClick={onClose}>{t('done')}</Button></>}>
      {roots.length === 0
        ? <EmptyState icon={<IconTrashOutlineRegular size={20} />} title={t('trash.empty.title')} body={t('trash.empty.desc')} />
        : <>
          <div className={css.trashBar}>
            <div className={css.trashSearch}>
              <QuietField value={query} onChange={setQuery} placeholder={t('trash.search')} label={t('trash.search')} width="100%" />
            </div>
            <Segmented variant="light" value={by} onChange={setBy} aria-label={t('trash.filter')} items={[{ id: 'all', label: t('trash.all') }, { id: 'agents', label: t('trash.agents') }]} />
          </div>
          <div role="list">
            {shown.length === 0 ? <p className={css.caption}>{t('trash.none')}</p> : null}
            {shown.map((doc) => {
              const from = doc.parent === null ? undefined : docs.find(other => other.id === doc.parent)
              const person = personOf(people, doc.trashedBy ?? doc.by ?? '')
              return <div key={doc.id} role="listitem" className={css.trashRow}>
                <span className={css.dim}>{docIcon(doc, 14)}</span>
                <div className={css.trashText}><span className={css.trunc}>{doc.title}</span>
                  <span className={css.caption}>{from === undefined ? t('trash.fromTop') : t(orphan(doc) ? 'trash.fromDeleted' : 'trash.from', { title: from.title })}
                    {doc.trashedAt === undefined ? '' : ` · ${ago(lang, doc.trashedAt, now)}`}</span></div>
                {doc.trashedBy === undefined && doc.by === undefined ? null : <PersonAvatar id={person.id} kind={person.kind} name={person.name} avatar={person.avatar} size={20} />}
                <Button variant="ghost" size="sm" icon={<IconRefreshOutlineRegular size={14} />} onClick={() => { void restore(doc) }}>{orphan(doc) ? t('trash.restoreTop') : t('trash.restore')}</Button>
                <kit.IconButton icon={IconTrashOutlineRegular} size="xs" label={t('trash.forever')} onClick={() => { setAsking(doc) }} />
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
