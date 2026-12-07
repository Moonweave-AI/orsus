/* oxlint-disable @stylistic/max-len -- one-line slash item descriptors and handlers keep DocPage readable */
/** The open page: shared header chrome, properties, Notion block/source editor, outline rail, and backlinks. */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AtSign, Bookmark, Calendar, CheckSquare, ChevronRight, Code2, Columns2, Database, File, FilePlus2, FileText, Film,
  Heading1, Heading2, Heading3, Heading4, Image, Info, LayoutList, Link2, List, ListChecks, ListCollapse, ListOrdered,
  Minus, MousePointerClick, Music, Paperclip, Quote, RefreshCw, Rocket, Sigma, Sparkles, Table2, Target, Type, FolderKanban,
} from 'lucide-react'
import {
  FileTypeIcon, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconRightUpOutlineRegular, lab, useEntitySurface,
} from '@moonweaveai/cantilune-client-ui-primitives'
import type { BodyState, DocsController } from './controller.ts'
import type { DocsT } from './locales.ts'
import { DIRECTIVE_BLOCK_TYPES, newBlockId, parseBlockPayload, parseBlocks, serializeBlocks, type Block as MarkdownBlock } from './markdown.ts'
import { NotionSpecialBlock } from './NotionBlocks.tsx'
import { ago, personOf } from './people.ts'
import { renderInline, TableBlock } from './Rich.tsx'
import { SpaceDocHeader } from './SpaceDocHeader.tsx'
import { backlinksOf, docIcon, parseDocIcon } from './tree.ts'
import type { CommentEntity, DocEntity, DocRefFile, DocRefTask, Person } from './types.ts'
import css from './Docs.module.css'

const { AgentAvatar, Avatar, Badge, BlockEditor, CollapsedSummary, I, InlineProperty, PropertyGrid, PropertyRow, useRemembered } = lab

const DIRECTIVE_SET: ReadonlySet<string> = new Set(DIRECTIVE_BLOCK_TYPES)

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
  /** Workspace tasks offered in the categorized `@` / `/task` object picker. */
  readonly tasks?: readonly DocRefTask[]
  /** Workspace files offered in the categorized `@` / `/file` object picker. */
  readonly files?: readonly DocRefFile[]
  readonly body: BodyState
  readonly outlineOpen?: boolean
  readonly sourceMode?: boolean
  /** Open another doc. */
  readonly onOpen: (id: string) => void
  /** Open a file named by a `dsh-file:` link. */
  readonly onOpenFile?: (id: string) => void
  /** Open a task named by a `task:` link or bare task key. */
  readonly onOpenTask?: (id: string) => void
}

/** Change handler of a property row the page shows read-only. */
export const unchanged = (): void => undefined

function toEditorBlocks(text: string): MarkdownBlock[] {
  const parsed = parseBlocks(text)
  return parsed.length > 0 ? parsed : [{ id: 'b0', type: 'p', text: '' }]
}

function isoDay(timestamp: number): string {
  const d = new Date(timestamp)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function statusBadge(t: DocsT, status: DocEntity['status']): ReactNode {
  switch (status) {
    case 'progress': return <Badge v="accent" dot="accent">{t('prop.status.progress')}</Badge>
    case 'done': return <Badge v="success" dot="success">{t('prop.status.done')}</Badge>
    case 'todo': return <Badge dot="neutral">{t('prop.status.todo')}</Badge>
    case 'active': return <Badge v="accent" dot="accent">{t('prop.status.active')}</Badge>
    case 'draft': return <Badge dot="warning">{t('prop.status.draft')}</Badge>
    case 'archived': return <Badge dot="neutral">{t('prop.status.archived')}</Badge>
    case undefined: return <Badge dot="neutral">{t('prop.status.unset')}</Badge>
  }
}

/**
 * Render one doc.
 * @param props - doc, its body, and the commands the page runs.
 * @returns the page column.
 */
export function DocPage(props: DocPageProps): ReactNode {
  const {
    t, lang, now, commands, doc, docs, comments, people, tasks = [], files = [], body, outlineOpen = false, sourceMode = false, onOpen, onOpenFile, onOpenTask,
  } = props
  const [value, setValue] = useState<MarkdownBlock[]>(() => toEditorBlocks(body.text))
  const [rawText, setRawText] = useState(body.text)
  const [propsOpen, setPropsOpen] = useRemembered('docs.props', false)
  const editorWrapRef = useRef<HTMLDivElement>(null)
  const valueRef = useRef(value)
  valueRef.current = value
  const latestBodyText = useRef(body.text)
  latestBodyText.current = body.text
  useEffect(() => {
    // Re-parse only when switching documents or receiving a fresh Host epoch; local keystrokes never re-parse.
    setValue(toEditorBlocks(latestBodyText.current))
    setRawText(latestBodyText.current)
  }, [doc.id, body.epoch])

  const mine = comments.filter(comment => comment.on.kind === 'doc' && comment.on.id === doc.id)
  const marks = mine.flatMap(({ id, anchor, resolved, detached }) => anchor === undefined || resolved === true ? []
    : [{ id, block: anchor.block, from: anchor.from, to: anchor.to, detached }])
  const backlinks = backlinksOf(docs, doc.id)
  const ownerId = doc.owner ?? doc.by
  const owner = ownerId === undefined ? undefined : personOf(people, ownerId)
  const creator = doc.by === undefined ? undefined : personOf(people, doc.by)
  const personAvatar = (person: Person, size: number): ReactNode => person.kind === 'agent'
    ? <AgentAvatar agentId={person.id} name={person.name} size={size} presence={false} />
    : <Avatar kind="human" name={person.name} size={size} />
  const personChip = (person: Person, size = 18): ReactNode => <span className={css.row}>{personAvatar(person, size)}<span>{person.name}</span></span>

  const edit = useCallback((blocks: MarkdownBlock[]): void => {
    const next = blocks.length > 0 ? blocks : [{ id: 'b0', type: 'p' as const, text: '' }]
    setValue(next)
    setRawText(serializeBlocks(next))
    commands.edit(doc.id, next)
  }, [commands, doc.id])

  const editSource = (next: string): void => {
    setRawText(next)
    setValue(toEditorBlocks(next))
    commands.editRaw(doc.id, next)
  }

  const updateBlockText = useCallback((blockId: string, nextText: string): void => {
    edit(valueRef.current.map(item => item.id === blockId ? { ...item, text: nextText } : item))
  }, [edit])

  const insertBlocksAfter = useCallback((blockId: string, inserted: readonly MarkdownBlock[]): void => {
    const cur = valueRef.current
    const idx = cur.findIndex(item => item.id === blockId)
    if (idx < 0) { edit([...cur, ...inserted]); return }
    edit([...cur.slice(0, idx + 1), ...inserted, ...cur.slice(idx + 1)])
  }, [edit])

  const special = (block: { readonly id: string; readonly type: string; readonly text: string }): ReactNode => {
    if (block.type === 'table') {
      return (
        <TableBlock
          text={block.text}
          people={people}
          docs={docs}
          onOpen={onOpen}
          {...(onOpenFile === undefined ? {} : { onOpenFile })}
          {...(onOpenTask === undefined ? {} : { onOpenTask })}
          addRowLabel={t('table.addRow')}
          addColLabel={t('table.addCol')}
          deleteRowLabel={t('table.deleteRow')}
          deleteColLabel={t('table.deleteCol')}
          newColLabel={index => t('table.col', { n: index })}
          onChange={(nextMarkdown) => { updateBlockText(block.id, nextMarkdown) }}
        />
      )
    }
    if (DIRECTIVE_SET.has(block.type)) {
      return (
        <NotionSpecialBlock
          block={block as MarkdownBlock}
          blocks={value}
          doc={doc}
          docs={docs}
          people={people}
          t={t}
          lang={lang}
          now={now}
          commands={commands}
          onOpen={onOpen}
          onUpdateBlock={updateBlockText}
          onInsertAfter={insertBlocksAfter}
        />
      )
    }
    return renderInline(block.text, people, docs, onOpen, onOpenFile, onOpenTask)
  }

  const docReferenceChip = (
    kind: 'page' | 'wiki',
    label: string,
    linked: DocEntity | undefined,
  ): lab.InlineChipSpec => {
    const parsedIcon = parseDocIcon(linked?.icon)
    return {
      kind,
      label,
      ...(parsedIcon?.kind === 'emoji' ? { iconEmoji: parsedIcon.value } : {}),
      ...(parsedIcon?.kind === 'image' ? { iconImage: parsedIcon.src } : {}),
      ...(parsedIcon?.kind === 'lucide' && parsedIcon.hex ? { iconColor: parsedIcon.hex } : {}),
    }
  }

  const renderInlineChip = useCallback((token: lab.InlineRefToken): lab.InlineChipSpec => {
    switch (token.kind) {
      case 'mention': {
        const person = people.find(candidate => candidate.id === token.target)
        const emptyRawLabel = token.raw.startsWith('[](')
        const label = emptyRawLabel ? (person?.name ?? token.target) : (token.label || person?.name || token.target)
        const avatarKind = person?.kind ?? (token.target.startsWith('agent-') ? 'agent' : 'human')
        return {
          kind: 'mention',
          label,
          accent: avatarKind === 'agent',
          avatarKind,
          avatarSeed: person?.name ?? label,
        }
      }
      case 'file':
        return { kind: 'file', label: token.label, title: token.target }
      case 'page': {
        const linked = docs.find(candidate => candidate.id === token.target)
        return docReferenceChip('page', token.label, linked)
      }
      case 'wiki': {
        const needle = token.target.trim().toLowerCase()
        const linked = docs.find(candidate => candidate.trashed !== true && (candidate.id === token.target || candidate.title.trim().toLowerCase() === needle))
        return docReferenceChip('wiki', token.label, linked)
      }
      case 'task':
        return { kind: 'task', label: token.label }
      case 'date':
        return { kind: 'date', label: token.label || token.target }
      case 'link':
        return { kind: 'link', label: token.label, href: token.target }
    }
  }, [people, docs])

  const entitySurface = useEntitySurface()
  const onClickRef = useCallback((token: lab.InlineRefToken): void => {
    switch (token.kind) {
      case 'page':
      case 'wiki':
        onOpen(token.target)
        break
      case 'file':
        if (onOpenFile !== undefined) onOpenFile(token.target)
        else entitySurface?.open?.({ kind: 'file', id: token.target, label: token.label }, 'peek')
        break
      case 'task':
        if (onOpenTask !== undefined) onOpenTask(token.target)
        else entitySurface?.open?.({ kind: 'task', id: token.target, label: token.label }, 'peek')
        break
      case 'mention':
        entitySurface?.open?.({ kind: 'person', id: token.target, label: token.label }, 'peek')
        break
      case 'date':
      case 'link':
        break
    }
  }, [onOpen, onOpenFile, onOpenTask, entitySurface])

  const wikilinkItems = useMemo(
    () => docs.filter(item => item.trashed !== true && item.id !== doc.id).map(item => ({ id: item.id, title: item.title, kind: item.kind })),
    [docs, doc.id],
  )
  const mentionItems = useMemo(
    () => people.map(item => ({ id: item.id, name: item.name, kind: item.kind })),
    [people],
  )
  const objects = useMemo<readonly lab.EditorObjectItem[]>(() => {
    const todayIso = isoDay(now)
    const tomorrowIso = isoDay(now + 86_400_000)
    return [
      ...people.map((person): lab.EditorObjectItem => ({
        id: person.id,
        kind: 'person',
        label: person.name,
        subtitle: person.kind === 'agent' ? t('person.agent') : undefined,
        markdown: `[${person.name}](mention:${person.id})`,
        icon: person.kind === 'agent'
          ? <AgentAvatar agentId={person.id} name={person.name} size={16} presence={false} />
          : <Avatar kind="human" name={person.name} size={16} />,
      })),
      ...docs
        .filter(item => item.trashed !== true && item.id !== doc.id)
        .map((item): lab.EditorObjectItem => ({
          id: item.id,
          kind: 'page',
          label: item.title,
          markdown: `[${item.title}](page:${item.id})`,
          icon: docIcon(item, 14),
        })),
      ...tasks
        .filter(task => task.trashed !== true)
        .map((task): lab.EditorObjectItem => ({
          id: task.id,
          kind: 'task',
          label: task.title,
          subtitle: task.id,
          markdown: `[${task.title}](task:${task.id})`,
          icon: <I icon={CheckSquare} size={14} />,
        })),
      ...files
        .filter(file => file.trashed !== true && file.kind !== 'folder')
        .map((file): lab.EditorObjectItem => ({
          id: file.id,
          kind: 'file',
          label: file.name,
          markdown: `[${file.name}](dsh-file:${file.id})`,
          icon: <FileTypeIcon path={file.name} size={14} />,
        })),
      {
        id: todayIso,
        kind: 'date',
        label: t('picker.today'),
        subtitle: todayIso,
        markdown: `[${todayIso}](date:${todayIso})`,
        icon: <I icon={Calendar} size={14} />,
      },
      {
        id: tomorrowIso,
        kind: 'date',
        label: t('picker.tomorrow'),
        subtitle: tomorrowIso,
        markdown: `[${tomorrowIso}](date:${tomorrowIso})`,
        icon: <I icon={Calendar} size={14} />,
      },
    ]
  }, [people, docs, doc.id, tasks, files, now, t])

  const objectLabels = useMemo<lab.ObjectPickerLabels>(() => ({
    people: t('picker.people'),
    pages: t('picker.pages'),
    tasks: t('picker.tasks'),
    files: t('picker.files'),
    dates: t('picker.dates'),
    empty: t('picker.empty'),
  }), [t])

  const formatLabels = useMemo(() => ({
    bold: t('format.bold'),
    italic: t('format.italic'),
    strike: t('format.strike'),
    code: t('format.code'),
    link: t('format.link'),
    comment: t('format.comment'),
  }), [t])

  const slashSectionLabels = useMemo<lab.SlashSectionLabels>(() => ({
    basic: t('slash.sec.basic'),
    media: t('slash.sec.media'),
    database: t('slash.sec.database'),
    advanced: t('slash.sec.advanced'),
  }), [t])

  const slashItems = useMemo<lab.SlashItem[]>(() => {
    const insertSpecialAt = (index: number, id: string, stripped: string, type: MarkdownBlock['type'], initialText: string): string => {
      const curList = valueRef.current
      const cur = curList[index]
      const tail: MarkdownBlock = { id: newBlockId(), type: 'p', text: '' }
      if (stripped.trim() === '' || cur === undefined) {
        edit([...curList.slice(0, index), { id, type, text: initialText }, tail, ...curList.slice(index + 1)])
        return id
      }
      const nbId = newBlockId()
      edit([...curList.slice(0, index), { ...cur, text: stripped }, { id: nbId, type, text: initialText }, tail, ...curList.slice(index + 1)])
      return nbId
    }

    return [
      // Basic Blocks
      { type: 'p', section: 'basic', icon: Type, labelKey: 'kText', description: t('slash.desc.p'), keywords: ['text', 'paragraph', 'plain', '文本', '段落'] },
      { type: 'h1', section: 'basic', icon: Heading1, labelKey: 'kHeading1', md: '#', description: t('slash.desc.h1'), keywords: ['heading 1', 'h1', 'title', '标题 1', '一级标题'] },
      { type: 'h2', section: 'basic', icon: Heading2, labelKey: 'kHeading2', md: '##', description: t('slash.desc.h2'), keywords: ['heading 2', 'h2', 'subtitle', '标题 2', '二级标题'] },
      { type: 'h3', section: 'basic', icon: Heading3, labelKey: 'kHeading3', md: '###', description: t('slash.desc.h3'), keywords: ['heading 3', 'h3', '标题 3', '三级标题'] },
      { type: 'h4', section: 'basic', icon: Heading4, label: t('slash.h4'), md: '####', description: t('slash.desc.h4'), keywords: ['heading 4', 'h4', '标题 4', '四级标题'] },
      { type: 'bullet', section: 'basic', icon: List, labelKey: 'kBulletedList', md: '-', description: t('slash.desc.bullet'), keywords: ['bullet list', 'unordered', '项目符号列表', '无序列表'] },
      { type: 'num', section: 'basic', icon: ListOrdered, labelKey: 'kNumberedList', md: '1.', description: t('slash.desc.num'), keywords: ['numbered list', 'ordered', '有序列表', '编号列表'] },
      { type: 'todo', section: 'basic', icon: ListChecks, labelKey: 'kToDo', md: '[]', description: t('slash.desc.todo'), keywords: ['to-do', 'todo', 'checkbox', 'task list', '待办事项', '清单'] },
      { type: 'toggle', section: 'basic', icon: ListCollapse, labelKey: 'kToggle', description: t('slash.desc.toggle'), keywords: ['toggle list', 'collapse', '折叠列表', '展开'] },
      {
        type: 'subpage',
        section: 'basic',
        icon: FilePlus2,
        label: t('slash.subpage'),
        description: t('slash.desc.subpage'),
        keywords: ['page', 'subpage', 'sub-page', 'child page', '子页面', '新建页面'],
        onSelect: ({ id, index, stripped }) => {
          const title = t('title.untitled')
          const blockId = insertSpecialAt(index, id, stripped, 'subpage', JSON.stringify({ pageId: '', title }))
          void commands.run('createDoc', { title, parent: doc.id, kind: 'page' }).then((res) => {
            if (res.ok) {
              const newId = (res.value as { readonly id?: string } | null)?.id
              if (newId) updateBlockText(blockId, JSON.stringify({ pageId: newId, title }))
            }
          })
          return true
        },
      },
      { type: 'callout', section: 'basic', icon: Info, labelKey: 'kCallout', description: t('slash.desc.callout'), keywords: ['callout', 'note', 'alert', 'info', '标注', '提示'] },
      { type: 'quote', section: 'basic', icon: Quote, labelKey: 'kQuote', md: '>', description: t('slash.desc.quote'), keywords: ['quote', 'blockquote', '引用'] },
      {
        type: 'table',
        section: 'basic',
        icon: Table2,
        label: t('slash.table'),
        md: '| |',
        description: t('slash.desc.table'),
        keywords: ['simple table', 'table', 'grid', '表格'],
        initial: `| ${t('table.col', { n: 1 })} | ${t('table.col', { n: 2 })} |\n| --- | --- |\n|  |  |`,
      },
      { type: 'divider', section: 'basic', icon: Minus, labelKey: 'kDivider', md: '---', description: t('slash.desc.divider'), keywords: ['divider', 'hr', 'line', '分隔线'] },
      { type: 'page_link', section: 'basic', icon: Link2, label: t('slash.page_link'), description: t('slash.desc.page_link'), keywords: ['link to page', 'page link', '链接到页面', '页面链接'], initial: JSON.stringify({ pageId: '', title: '' }) },

      // Media Blocks
      { type: 'image', section: 'media', icon: Image, label: t('slash.image'), description: t('slash.desc.image'), keywords: ['image', 'photo', 'picture', 'img', '图片', '照片'], initial: JSON.stringify({ url: '', caption: '' }) },
      { type: 'video', section: 'media', icon: Film, label: t('slash.video'), description: t('slash.desc.video'), keywords: ['video', 'youtube', 'bilibili', 'vimeo', '视频'], initial: JSON.stringify({ url: '', caption: '' }) },
      { type: 'audio', section: 'media', icon: Music, label: t('slash.audio'), description: t('slash.desc.audio'), keywords: ['audio', 'podcast', 'music', 'mp3', '音频'], initial: JSON.stringify({ url: '', title: '' }) },
      { type: 'code', section: 'media', icon: Code2, labelKey: 'kCodeBlock', md: '```', description: t('slash.desc.code'), keywords: ['code block', 'snippet', '代码', '代码块'] },
      { type: 'file', section: 'media', icon: File, label: t('slash.fileBlock'), description: t('slash.desc.file'), keywords: ['file', 'attachment', 'pdf', '文件', '附件'], initial: JSON.stringify({ name: '', url: '', size: '', mime: '' }) },
      { type: 'bookmark', section: 'media', icon: Bookmark, label: t('slash.bookmark'), description: t('slash.desc.bookmark'), keywords: ['web bookmark', 'bookmark', 'link card', '网页书签', '书签'], initial: JSON.stringify({ url: '', title: '', description: '' }) },

      // Database Blocks
      {
        type: 'inline_db',
        section: 'database',
        icon: Database,
        label: t('slash.inline_db'),
        description: t('slash.desc.inline_db'),
        keywords: ['database', 'inline database', 'table view', '数据库', '嵌入式数据库'],
        onSelect: ({ id, index, stripped }) => {
          const blockId = insertSpecialAt(index, id, stripped, 'inline_db', JSON.stringify({ dbId: '', viewKind: 'table' }))
          void commands.run('createDoc', { title: `${doc.title} · ${t('starter.db')}`, parent: doc.id, kind: 'db' }).then((res) => {
            if (res.ok) {
              const dbId = (res.value as { readonly id?: string } | null)?.id
              if (dbId) updateBlockText(blockId, JSON.stringify({ dbId, viewKind: 'table' }))
            }
          })
          return true
        },
      },
      {
        type: 'linked_db',
        section: 'database',
        icon: FolderKanban,
        label: t('slash.linked_db'),
        description: t('slash.desc.linked_db'),
        keywords: ['linked database', 'linked view of database', 'database view', '关联数据库', '关联数据库视图'],
        initial: JSON.stringify({ dbId: '', viewKind: 'table' }),
      },

      // Advanced Blocks + Inline Object Pickers
      { type: 'toc', section: 'advanced', icon: LayoutList, label: t('slash.toc'), description: t('slash.desc.toc'), keywords: ['table of contents', 'toc', 'outline', '目录'], initial: '{}' },
      { type: 'math', section: 'advanced', icon: Sigma, label: t('slash.math'), md: '$$', description: t('slash.desc.math'), keywords: ['equation', 'math', 'latex', 'katex', 'formula', '公式', '数学公式'], initial: JSON.stringify({ tex: 'E = mc^2' }) },
      { type: 'button', section: 'advanced', icon: MousePointerClick, label: t('slash.button'), description: t('slash.desc.button'), keywords: ['action button', 'button', 'automation', '按钮', '快捷按钮'], initial: JSON.stringify({ label: t('block.button.defaultLabel'), action: 'add_block', payload: '', targetId: '' }) },
      { type: 'breadcrumbs', section: 'advanced', icon: ChevronRight, label: t('slash.breadcrumbs'), description: t('slash.desc.breadcrumbs'), keywords: ['breadcrumbs', 'path', 'navigation', '路径栏', '面包屑'], initial: '{}' },
      { type: 'tabs', section: 'advanced', icon: Columns2, label: t('slash.tabs'), description: t('slash.desc.tabs'), keywords: ['tabs', 'tabbed', '选项卡', '标签页'], initial: JSON.stringify({ active: 0, tabs: [{ id: 't1', title: `${t('block.tabs.tab')} 1`, body: '' }, { id: 't2', title: `${t('block.tabs.tab')} 2`, body: '' }] }) },
      { type: 'synced', section: 'advanced', icon: RefreshCw, label: t('slash.synced'), description: t('slash.desc.synced'), keywords: ['synced block', 'sync', 'mirror', '同步区块', '同步块'], initial: JSON.stringify({ syncId: `sync-${Date.now().toString(36)}`, text: '' }) },
      { type: 'toggle_h1', section: 'advanced', icon: Heading1, label: t('slash.toggle_h1'), description: t('slash.desc.toggle_h'), keywords: ['toggle heading 1', 'toggle h1', 'collapsible heading 1', '折叠一级标题', '折叠标题 1'], initial: JSON.stringify({ title: '', body: '', open: true }) },
      { type: 'toggle_h2', section: 'advanced', icon: Heading2, label: t('slash.toggle_h2'), description: t('slash.desc.toggle_h'), keywords: ['toggle heading 2', 'toggle h2', 'collapsible heading 2', '折叠二级标题', '折叠标题 2'], initial: JSON.stringify({ title: '', body: '', open: true }) },
      { type: 'toggle_h3', section: 'advanced', icon: Heading3, label: t('slash.toggle_h3'), description: t('slash.desc.toggle_h'), keywords: ['toggle heading 3', 'toggle h3', 'collapsible heading 3', '折叠三级标题', '折叠标题 3'], initial: JSON.stringify({ title: '', body: '', open: true }) },
      { type: 'columns', section: 'advanced', icon: Columns2, label: t('slash.columns'), description: t('slash.desc.columns'), keywords: ['2 columns', '3 columns', 'columns', 'layout', '多栏布局', '两栏', '三栏'], initial: JSON.stringify({ cols: ['', ''] }) },
      { type: 'ai_block', section: 'advanced', icon: Sparkles, label: t('slash.ai_block'), description: t('slash.desc.ai_block'), keywords: ['ai assist', 'ai block', 'generate', 'summarize', 'ai 生成', 'ai 助手'], initial: JSON.stringify({ prompt: '', output: '' }) },
      { type: 'mention', section: 'advanced', icon: AtSign, label: t('slash.mention'), md: '@', pickerKind: 'all', keywords: ['mention', 'person', 'agent', '提及', '成员'] },
      { type: 'page', section: 'advanced', icon: FileText, label: t('slash.page'), md: '[[', pickerKind: 'page', keywords: ['mention page', 'link page', '链接页面'] },
      { type: 'task', section: 'advanced', icon: CheckSquare, label: t('slash.task'), pickerKind: 'task', keywords: ['mention task', 'link task', '链接任务'] },
      { type: 'file_ref', section: 'advanced', icon: Paperclip, label: t('slash.file'), pickerKind: 'file', keywords: ['mention file', 'link file', '链接文件'] },
      { type: 'date', section: 'advanced', icon: Calendar, label: t('slash.date'), pickerKind: 'date', keywords: ['date', 'today', 'tomorrow', '插入日期', '日期'] },
    ]
  }, [commands, doc.id, doc.title, edit, t, updateBlockText])

  const projectOptions = useMemo(() => {
    const names = new Set<string>([
      ...docs.flatMap(item => item.project === undefined ? [] : [item.project]),
      'v2.0',
      t('prop.project.onboarding'),
      t('prop.project.kb'),
    ])
    return [{ id: '', label: t('prop.empty') }, ...[...names].map(name => ({ id: name, label: name }))]
  }, [docs, t])

  const ownerOptions = useMemo(() => ([
    { id: '', label: t('prop.empty') },
    ...people.map(person => ({
      id: person.id,
      label: person.name,
      sub: person.kind === 'agent' ? t('person.agent') : undefined,
      art: person.kind === 'agent'
        ? <AgentAvatar agentId={person.id} name={person.name} size={16} presence={false} />
        : <Avatar kind="human" name={person.name} size={16} />,
    })),
  ]), [people, t])

  const createdDate = doc.created === undefined ? null : new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric' }).format(doc.created)
  const rows: readonly ReactNode[] = [
    <InlineProperty key="owner" kind="person" label={t('prop.owner')} value={ownerId === undefined ? [] : [ownerId]}
      onChange={(next) => { const nextOwner = next[0]; void commands.run('setDocMeta', { id: doc.id, owner: nextOwner === undefined || nextOwner === '' ? null : nextOwner }) }}
      options={ownerOptions}
      display={owner === undefined ? <span className={css.dim}>{t('prop.empty')}</span> : personChip(owner, 20)} />,
    <InlineProperty key="status" kind="select" label={t('prop.status')} value={doc.status ?? null}
      onChange={(next) => { void commands.run('setDocMeta', { id: doc.id, status: next === '' ? null : next }) }}
      options={[
        { id: '', label: t('prop.status.unset') },
        { id: 'draft', label: t('prop.status.draft') },
        { id: 'active', label: t('prop.status.active') },
        { id: 'todo', label: t('prop.status.todo') },
        { id: 'progress', label: t('prop.status.progress') },
        { id: 'done', label: t('prop.status.done') },
        { id: 'archived', label: t('prop.status.archived') },
      ]}
      display={statusBadge(t, doc.status)} />,
    <InlineProperty key="project" kind="select" label={t('prop.project')} value={doc.project ?? null}
      onChange={(next) => { void commands.run('setDocMeta', { id: doc.id, project: next === '' ? null : next }) }}
      options={projectOptions}
      display={doc.project === undefined ? <span className={css.dim}>{t('prop.empty')}</span> : <span className={css.row}><Rocket size={14} strokeWidth={1.5} /><span>{doc.project}</span></span>} />,
    <InlineProperty key="goal" kind="text" label={t('prop.goal')} value={doc.goal ?? ''}
      onChange={(next) => { const trimmed = next.trim(); void commands.run('setDocMeta', { id: doc.id, goal: trimmed === '' ? null : trimmed }) }}
      display={doc.goal === undefined ? <span className={css.dim}>{t('prop.empty')}</span> : <span className={css.row}><Target size={14} strokeWidth={1.5} /><span>{doc.goal}</span></span>} />,
    <PropertyRow key="agents" label={t('prop.agents')} onClick={() => { commands.openDialog('share') }}>
      {doc.shares.length === 0 ? <span className={css.dim}>{t('prop.empty')}</span> : <span className={css.row}>{doc.shares.map((share) => {
        const person = personOf(people, share.who)
        return <span key={share.who} className={css.row}>{personAvatar(person, 18)}<span>{person.name}</span>
          <Badge {...share.role === 'edit' ? { v: 'accent' as const } : {}}>{t(share.role === 'edit' ? 'role.edit' : 'role.view')}</Badge></span>
      })}</span>}
    </PropertyRow>,
    <PropertyRow key="created" label={t('prop.created')}>
      {creator === undefined && createdDate === null ? <span className={css.dim}>{t('prop.empty')}</span>
        : creator !== undefined && createdDate !== null ? <span className={css.row}>{personAvatar(creator, 18)}<span className={css.dim}>{`${creator.name} · ${createdDate}`}</span></span>
          : creator !== undefined ? personChip(creator)
            : <span className={css.dim}>{createdDate}</span>}
    </PropertyRow>,
    <PropertyRow key="updated" label={t('prop.updated')}><span className={css.dim}>{t('prop.updated.text', { when: ago(lang, doc.updated, now) })}</span></PropertyRow>,
  ]

  const headings = value.flatMap((b) => {
    if (b.type === 'h1' || b.type === 'h2' || b.type === 'h3' || b.type === 'h4') {
      return [{ id: b.id, level: Number(b.type.slice(1)), text: b.text }]
    }
    if (b.type === 'toggle_h1' || b.type === 'toggle_h2' || b.type === 'toggle_h3') {
      const parsed = parseBlockPayload<{ title: string }>(b.text, { title: '' })
      return [{ id: b.id, level: Number(b.type.slice(-1)), text: parsed.title }]
    }
    return []
  })
  const outlineRail = outlineOpen ? (
    <nav className={css.outline} aria-label={t('outline.title')}>
      <span className={css.outlineTitle}>{t('outline.title')}</span>
      {headings.length === 0 ? (
        <span className={css.caption}>{t('outline.empty')}</span>
      ) : headings.map(h => (
        <button
          key={h.id}
          type="button"
          className={`${css.outlineItem} ${css.trunc}`}
          style={{ paddingLeft: (h.level - 1) * 8 + 6 }}
          onClick={() => {
            document.querySelector(`[data-be-row][data-id="${h.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }}
        >
          {h.text || t('title.untitled')}
        </button>
      ))}
    </nav>
  ) : null

  return (
    <SpaceDocHeader t={t} commands={commands} doc={doc} width="read" aside={outlineRail}>
      <div className={css.props}>
        <PropertyGrid>{rows.slice(0, 3)}</PropertyGrid>
        <lab.Collapse open={propsOpen}><PropertyGrid>{rows.slice(3)}</PropertyGrid></lab.Collapse>
      </div>
      <button type="button" className={css.more} onClick={() => { setPropsOpen(!propsOpen) }}>
        <I icon={propsOpen ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular} size={12} />
        {propsOpen ? t('props.hide') : t('props.more', { count: rows.length - 3 })}
      </button>
      <div className={css.hrSoft} />
      {sourceMode ? (
        <textarea
          className={css.sourceArea}
          aria-label={t('mode.source')}
          value={rawText}
          onChange={(e) => { editSource(e.target.value) }}
        />
      ) : (
        <div ref={editorWrapRef}>
          <BlockEditor
            key={`${doc.id}:${body.epoch}`}
            value={value}
            onChange={(next) => { edit(next as MarkdownBlock[]) }}
            special={special}
            slashItems={slashItems}
            slashSectionLabels={slashSectionLabels}
            renderInlineChip={renderInlineChip}
            onClickRef={onClickRef}
            objects={objects}
            objectLabels={objectLabels}
            wikilinkItems={wikilinkItems}
            mentionItems={mentionItems}
            formatLabels={formatLabels}
            onCommentSelection={(range) => {
              commands.setAnchor(range)
              if (!commands.ui.getSnapshot().commentsOpen) commands.toggleComments()
            }}
            placeholder={t('editor.placeholder')}
            marks={marks}
            onMarkClick={() => { if (!commands.ui.getSnapshot().commentsOpen) commands.toggleComments() }}
            onRange={(range) => { commands.setAnchor(range) }}
          />
          <div
            className={css.canvasTail}
            data-doc-tail=""
            onMouseDown={(e) => {
              e.preventDefault()
              const tail = editorWrapRef.current?.querySelector<HTMLElement>('[data-be-tail]')
              tail?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
            }}
          />
        </div>
      )}
      {backlinks.length === 0 ? null : <CollapsedSummary className={css.backlinks} pageKey="docs.backlinks" label={t('backlinks')} state={t('backlinks.count', { count: backlinks.length })}>
        {backlinks.map(link => <button key={link.id} type="button" className={css.backlink} onClick={() => { onOpen(link.id) }}>
          {docIcon(link, 14)}<span className={css.grow}>{link.title}</span><I icon={IconRightUpOutlineRegular} size={12} /></button>)}
      </CollapsedSummary>}
    </SpaceDocHeader>
  )
}
