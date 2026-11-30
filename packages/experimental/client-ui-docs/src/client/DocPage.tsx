/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** The open page: icon, title, properties, block editor, and backlinks. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  IconAgentPresetOutlineRegular, IconChecklistOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconDatabaseOutlineRegular, IconListPenOutlineRegular, IconRightUpOutlineRegular, lab,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { BodyState, DocsController } from './controller.ts'
import type { DocsT } from './locales.ts'
import { parseBlocks, type Block as MarkdownBlock } from './markdown.ts'
import { ago, personOf } from './people.ts'
import { RichParagraph, TableBlock } from './Rich.tsx'
import { backlinksOf } from './tree.ts'
import type { CommentEntity, DocEntity, Person } from './types.ts'
import css from './Docs.module.css'

type LabIcon = lab.LabIcon
const { Avatar, Badge, BlockEditor, Button, CollapsedSummary, I, InlineProperty, InlineText, Menu, PageFrame, PropertyGrid, PropertyRow } = lab

/** Icons offered by the page icon menu; the Host stores the glyph text. */
const ICONS = ['📄', '🗺️', '🚀', '✅', '📓', '🧭', '🔧', '📊', '💡', '🔒'] as const

/** Props of {@link DocPage}. */
export interface DocPageProps {
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly commands: DocsController
  readonly doc: DocEntity
  readonly docs: readonly DocEntity[]
  readonly comments: readonly CommentEntity[]
  readonly people: readonly Person[]
  readonly body: BodyState
  /** Open another doc. */
  readonly onOpen: (id: string) => void
}

/** Change handler of a property row the page shows read-only. */
export const unchanged = (): void => undefined

/** Tooltip carrier for a control the page shows but cannot run yet. */
function Disabled({ reason, children }: { readonly reason: string; readonly children: ReactNode }): ReactNode {
  return <span className={css.disabled} title={reason}>{children}</span>
}

/**
 * Render one doc.
 * @param props - doc, its body, and the commands the page runs.
 * @returns the page column.
 */
export function DocPage({ t, lang, now, commands, doc, docs, comments, people, body, onOpen }: DocPageProps): ReactNode {
  const initial = useMemo(() => parseBlocks(body.text), [body.text, body.epoch])
  const [value, setValue] = useState<MarkdownBlock[]>(initial)
  const [title, setTitle] = useState(doc.title)
  const [propsOpen, setPropsOpen] = useState(false)
  useEffect(() => { setValue(initial) }, [initial])
  useEffect(() => { setTitle(doc.title) }, [doc.title, doc.id])
  const mine = comments.filter(comment => comment.on.kind === 'doc' && comment.on.id === doc.id)
  const marks = mine.flatMap(({ id, anchor, resolved, detached }) => anchor === undefined || resolved === true ? []
    : [{ id, block: anchor.block, from: anchor.from, to: anchor.to, detached }])
  const backlinks = backlinksOf(docs, doc.id)
  const empty = value.length === 0
  const soon = t('soon')
  const creator = doc.by === undefined ? undefined : personOf(people, doc.by)
  const personChip = (person: Person, size = 18): ReactNode => <span className={css.row}><Avatar kind={person.kind} name={person.name} size={size} /><span>{person.name}</span></span>
  const rename = (next: string): void => {
    const text = next.trim()
    if (text === '' || text === doc.title) { setTitle(doc.title); return }
    void commands.run('renameDoc', { id: doc.id, title: text })
  }
  const edit = (blocks: MarkdownBlock[]): void => {
    setValue(blocks)
    commands.edit(doc.id, blocks)
    void commands.reanchor(doc.id, blocks)
  }
  /** The editor calls this only for the `rich` and `table` types this page produces. */
  const special = (block: { readonly type: string; readonly text: string }): ReactNode =>
    block.type === 'table' ? <TableBlock text={block.text} /> : <RichParagraph text={block.text} people={people} onOpen={onOpen} />
  const rows: readonly ReactNode[] = [
    <InlineProperty key="owner" kind="person" label={t('prop.owner')} value={doc.by === undefined ? [] : [doc.by]} readOnly onChange={unchanged}
      options={people.filter(person => person.kind === 'human').map(person => ({ id: person.id, label: person.name, art: <Avatar name={person.name} size={16} /> }))}
      display={<span title={soon}>{creator === undefined ? <span className={css.dim}>{t('prop.empty')}</span> : personChip(creator, 20)}</span>} />,
    <InlineProperty key="status" kind="select" label={t('prop.status')} value={doc.status ?? null}
      onChange={(next) => { void commands.run('setDocMeta', { id: doc.id, status: next === '' || next === null ? null : next }) }}
      options={[
        { id: '', label: t('prop.status.unset') },
        { id: 'draft', label: t('prop.status.draft') },
        { id: 'active', label: t('prop.status.active') },
        { id: 'archived', label: t('prop.status.archived') },
      ]}
      display={<Badge dot={doc.status === 'active' ? 'success' : doc.status === 'draft' ? 'warning' : 'neutral'}>{doc.status === undefined ? t('prop.status.unset') : t(`prop.status.${doc.status}`)}</Badge>} />,
    <InlineProperty key="project" kind="text" label={t('prop.project')} value={doc.project ?? ''}
      onChange={(next) => { const trimmed = next.trim(); void commands.run('setDocMeta', { id: doc.id, project: trimmed === '' ? null : trimmed }) }}
      display={doc.project === undefined ? <span className={css.dim}>{t('prop.empty')}</span> : <span>{doc.project}</span>} />,
    <PropertyRow key="agents" label={t('prop.agents')}>
      {doc.shares.length === 0 ? <span className={css.dim}>{t('prop.empty')}</span> : <span className={css.row}>{doc.shares.map((share) => {
        const person = personOf(people, share.who)
        return <span key={share.who} className={css.row}><Avatar kind={person.kind} name={person.name} size={18} /><span>{person.name}</span>
          <Badge {...share.role === 'edit' ? { v: 'accent' as const } : {}}>{t(share.role === 'edit' ? 'role.edit' : 'role.view')}</Badge></span>
      })}</span>}
    </PropertyRow>,
    <PropertyRow key="created" label={t('prop.created')}>{creator === undefined ? <span className={css.dim}>{t('prop.empty')}</span> : personChip(creator)}</PropertyRow>,
    <PropertyRow key="updated" label={t('prop.updated')}><span className={css.dim}>{t('prop.updated.text', { when: ago(lang, doc.updated, now) })}</span></PropertyRow>,
  ]
  const starters: readonly [LabIcon, string][] = [
    [IconListPenOutlineRegular, t('starter.notes')], [IconChecklistOutlineRegular, t('starter.tasks')],
    [IconDatabaseOutlineRegular, t('starter.database')], [IconAgentPresetOutlineRegular, t('starter.agent')],
  ]
  return (
    <article className={css.doc} aria-label={doc.title}>
      <PageFrame width="read" pageId={doc.id} fullWidthToggle>
        <div className={css.chrome}>
          <Menu label={t('icon.change')} trigger={p => <button ref={p.ref} type="button" className={css.icon} aria-label={t('icon.change')} aria-haspopup="menu" aria-expanded={p.open} onClick={p.onClick}>
            {doc.icon ?? <I icon={IconListPenOutlineRegular} size={28} />}</button>}
          items={[...ICONS.map(glyph => ({ id: glyph, label: glyph, checked: doc.icon === glyph, onSelect: () => { void commands.run('setDocIcon', { id: doc.id, icon: glyph }) } })),
            ...doc.icon === undefined ? [] : [{ type: 'sep' as const }, { id: 'none', label: t('icon.remove'), onSelect: () => { void commands.run('setDocIcon', { id: doc.id, icon: null }) } }]]} />
          <span className={css.coverAct}><Disabled reason={t('reason.notAvailable')}><Button v="ghost" size="xs" disabled>{t('cover.add')}</Button></Disabled></span>
        </div>
        <InlineText as="h1" className={css.title} value={title} onChange={setTitle} onCommit={rename} placeholder={t('title.placeholder')} ariaLabel={t('title.label')} />
        {empty ? null : <>
          <div className={css.props}>
            <PropertyGrid>{rows.slice(0, 3)}</PropertyGrid>
            <lab.Collapse open={propsOpen}><PropertyGrid>{rows.slice(3)}</PropertyGrid></lab.Collapse>
          </div>
          <button type="button" className={css.more} onClick={() => { setPropsOpen(!propsOpen) }}>
            <I icon={propsOpen ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular} size={12} />
            {propsOpen ? t('props.hide') : t('props.more', { count: rows.length - 3 })}
          </button>
          <div className={css.hrSoft} />
        </>}
        {empty
          ? <div className={css.starters}>{starters.map(([icon, label]) => <Disabled key={label} reason={t('reason.notAvailable')}>
            <button type="button" className={css.starter} disabled><I icon={icon} size={14} />{label}</button></Disabled>)}</div>
          : null}
        <BlockEditor key={`${doc.id}:${body.epoch}`} value={value} onChange={(next) => { edit(next as MarkdownBlock[]) }} special={special} placeholder={t('editor.placeholder')}
          marks={marks} onMarkClick={() => { if (!commands.ui.getSnapshot().commentsOpen) commands.toggleComments() }}
          onRange={(range) => { commands.setAnchor(range) }} />
        {backlinks.length === 0 ? null : <CollapsedSummary className={css.backlinks} pageKey="docs.backlinks" label={t('backlinks')} state={t('backlinks.count', { count: backlinks.length })}>
          {backlinks.map(link => <button key={link.id} type="button" className={css.backlink} onClick={() => { onOpen(link.id) }}>
            <I icon={IconListPenOutlineRegular} size={14} /><span className={css.grow}>{link.title}</span><I icon={IconRightUpOutlineRegular} size={12} /></button>)}
        </CollapsedSummary>}
      </PageFrame>
    </article>
  )
}
