/**
 * What a database row's own page adds below its note: its checklist, the recorded actions on it, and its comments.
 * The checklist and comments live on the row's linked Space page, which the first comment creates.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/RowExtras
 */

import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Undo2 } from 'lucide-react'
import { Button, TaskStatusIcon, kit, type TaskStatusIconStatus, formatUiPrimitiveText } from '@moonweaveai/orsus-client-ui-primitives'
import type { ActivityEntry } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { CommentComposer, CommentThreads } from './Comments.tsx'
import type { DocsController, Outcome } from './controller.ts'
import type { DocsT } from './locales.ts'
import { parseBlocks, serializeBlocks, type Block } from './markdown.ts'
import { ago, personOf } from './people.ts'
import type { DbRowEntity, DbRowStatus, Person } from './types.ts'
import css from './Docs.module.css'

const { Check, PersonAvatar } = kit

const ACTIONS = {
  'doc.db-row-created': 'db.act.created',
  'doc.db-row-updated': 'db.act.updated',
  'doc.db-row-duplicated': 'db.act.duplicated',
} as const

/** Props of {@link RowExtras}. */
export interface RowExtrasProps {
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly commands: DocsController
  /** The database page. */
  readonly docId: string
  /** Changes whenever the database changes, so its activity is read again. */
  readonly rev: number
  readonly row: DbRowEntity
  readonly people: readonly Person[]
  readonly report: (outcome: Outcome, done?: string) => void
  /** The reader may not write the database: the checklist and the first comment, which creates a page, are off. */
  readonly readOnly?: boolean
  /** Open the row's linked task. */
  readonly onOpenTask?: ((id: string) => void) | undefined
}

const TASK_STATUSES: readonly TaskStatusIconStatus[] = ['backlog', 'todo', 'progress', 'review', 'done', 'canceled']
const ROW_STATUSES: readonly DbRowStatus[] = ['todo', 'progress', 'review', 'blocked', 'done']

/**
 * Render the checklist, activity and comments of one row.
 * @param props - the row, its database and the page commands.
 * @returns the sections.
 */
export function RowExtras({
  t, lang, now, commands, docId, rev, row, people, report, readOnly = false, onOpenTask,
}: RowExtrasProps): ReactNode {
  const subscribe = useCallback((listener: () => void) => commands.source.subscribe(listener), [commands.source])
  const model = useSyncExternalStore(subscribe, () => commands.source.getSnapshot())
  const pageId = row.rowPageId
  const [page, setPage] = useState<{
    readonly id: string
    readonly text: string
    readonly blocks: readonly Block[]
    readonly head: string | null
  } | null>(null)
  const [bodyDraft, setBodyDraft] = useState('')
  const [entries, setEntries] = useState<readonly ActivityEntry[]>([])

  const readPage = useCallback(async (id: string): Promise<void> => {
    const body = await commands.readBody(id)
    const text = body?.text ?? ''
    setPage(body === null ? null : { id, text, blocks: parseBlocks(text), head: body.headRevisionId })
    setBodyDraft(text)
  }, [commands])
  useEffect(() => {
    if (pageId !== undefined) void readPage(pageId)
    else { setPage(null); setBodyDraft('') }
  }, [pageId, readPage])

  useEffect(() => {
    let active = true
    void commands.activity(docId).then((items) => {
      if (active) setEntries(items.filter((item) => {
        const rowId = item.text.params?.['rowId']
        // Entries without a row id can only be matched by title.
        return item.result === 'applied' && (rowId === undefined ? item.text.params?.['title'] === row.title : rowId === row.id)
      }))
    })
    return () => { active = false }
  }, [commands, docId, rev, row.id, row.title])

  const loaded = page !== null && page.id === pageId ? page : null
  const toggle = async (from: NonNullable<typeof page>, target: Block): Promise<void> => {
    const next = from.blocks.map(block => block.id === target.id ? { ...block, checked: block.checked !== true } : block)
    report(await commands.run('writeDoc', { id: from.id, text: serializeBlocks([...next]), expectedHeadId: from.head }))
    await readPage(from.id)
  }
  /** The first comment creates the row's page. */
  const comment = async (text: string): Promise<boolean> => {
    const opened = await commands.run('openDbRowPage', { docId, rowId: row.id })
    report(opened)
    if (!opened.ok) return false
    const id = (opened.value as { readonly pageId: string }).pageId
    const outcome = await commands.run('createComment', { on: { kind: 'doc', id }, text })
    report(outcome)
    return outcome.ok
  }
  /** Take back the newest recorded change; the notice offers to apply a status again. */
  const undo = async (entry: ActivityEntry, status: DbRowStatus | undefined): Promise<void> => {
    const outcome = await commands.undoActivity(entry.id)
    const redo = status === undefined ? {} : { undo: () => commands.run('updateDbRow', { docId, rowId: row.id, patch: { status } }) }
    report(outcome.ok ? { ...outcome, ...redo } : outcome, t('db.act.undone', { name: personOf(people, entry.actor.id).name }))
  }
  const savePageContent = async (nextText: string): Promise<void> => {
    if (readOnly) return
    const normalized = nextText.replace(/\r\n?/gu, '\n')
    let targetId = pageId
    if (targetId === undefined) {
      if (normalized.trim() === '') return
      const opened = await commands.run('openDbRowPage', { docId, rowId: row.id })
      if (!opened.ok) { report(opened); return }
      targetId = (opened.value as { readonly pageId: string }).pageId
    }
    const outcome = await commands.run('writeDoc', {
      id: targetId,
      text: normalized,
      ...(loaded?.id === targetId && loaded.head !== null ? { expectedHeadId: loaded.head } : {}),
    })
    report(outcome)
    if (outcome.ok) await readPage(targetId)
  }

  const taskId = row.task
  const task = taskId === undefined ? undefined : model.tasks.find(item => item.id === taskId)
  const taskStatus = TASK_STATUSES.find(item => item === task?.status)
  const assignee = typeof task?.assignee === 'string' ? personOf(people, task.assignee) : undefined
  // The store answers newest first; the section reads from the row's creation down to its latest change.
  const shown = entries.flatMap((entry) => {
    const key = ACTIONS[entry.text.key as keyof typeof ACTIONS] as (typeof ACTIONS)[keyof typeof ACTIONS] | undefined
    return key === undefined ? [] : [{ entry, key }]
  }).reverse()
  return (
    <>
      {(!readOnly || (loaded !== null && loaded.text.trim() !== '')) && (
        <>
          <h3 className={css.rowSection}>{t('db.row.pageContent')}</h3>
          {readOnly ? (
            <div className={css.rowNote}>{loaded?.text}</div>
          ) : (
            <textarea
              rows={4}
              className={css.dbRowBodyArea}
              value={bodyDraft}
              placeholder={t('db.row.pageBodyPh')}
              aria-label={t('db.row.pageContent')}
              onChange={(e) => { setBodyDraft(e.target.value) }}
              onBlur={() => {
                if (bodyDraft !== (loaded?.text ?? '')) {
                  void savePageContent(bodyDraft)
                }
              }}
            />
          )}
        </>
      )}
      {loaded?.blocks.filter(block => block.type === 'todo').map(block => (
        <button key={block.id} type="button" role="checkbox" aria-checked={block.checked === true} className={css.rowTodo}
          disabled={readOnly} onClick={() => { void toggle(loaded, block) }}>
          <Check on={block.checked === true} />
          <span>{block.text}</span>
        </button>
      ))}
      {taskId === undefined ? null : (
        <>
          <h3 className={css.rowSection}>{t('db.linkedTask')}</h3>
          <button type="button" className={css.rowTask} disabled={onOpenTask === undefined}
            onClick={() => { onOpenTask?.(taskId) }}>
            {taskStatus === undefined ? null : <TaskStatusIcon status={taskStatus} size={14} />}
            {/^[A-Z][A-Z0-9]*-\d+$/u.test(taskId) ? <span className={css.rowTaskId}>{taskId}</span> : null}
            <span className={css.rowTaskTitle}>{task?.title ?? formatUiPrimitiveText('gone.task')}</span>
            {assignee === undefined ? null
              : <PersonAvatar id={assignee.id} name={assignee.name} kind={assignee.kind} avatar={assignee.avatar} size={18} presence />}
          </button>
        </>
      )}
      <h3 className={css.rowSection}>{t('db.activity')}</h3>
      {shown.length === 0 ? <p className={css.caption}>{t('db.activityNone')}</p> : shown.map(({ entry, key }, index) => {
        const who = personOf(people, entry.actor.id)
        const status = key === 'db.act.updated' ? ROW_STATUSES.find(item => item === entry.text.params?.['status']) : undefined
        return (
          <div key={entry.id} className={css.rowAct}>
            <PersonAvatar id={who.id} name={who.name} kind={who.kind} avatar={who.avatar} size={18} presence />
            <span className={css.rowActText}>
              {status === undefined ? t(key, { name: who.name }) : t('db.act.status', { name: who.name, status: t(`db.status.${status}`) })}
            </span>
            {index === shown.length - 1 && !readOnly && entry.undoable && key === 'db.act.updated'
              ? <Button variant="ghost" size="xs" icon={<Undo2 size={14} />} onClick={() => { void undo(entry, status) }}>{t('undo')}</Button>
              : <span className={css.caption}>{ago(lang, entry.at, now)}</span>}
          </div>
        )
      })}
      {readOnly && pageId === undefined ? null : <h3 className={css.rowSection} data-comments="">{t('comments.title')}</h3>}
      {pageId === undefined ? readOnly ? null : (
        <CommentComposer t={t} self={people.find(item => item.self)} avatarSize={20} label={t('comments.add')}
          placeholder={t('db.commentPh')} people={people} onSend={comment} />
      ) : (
        <CommentThreads inline t={t} now={now} commands={commands} docId={pageId}
          comments={model.comments} people={people} anchor={null} report={report} />
      )}
    </>
  )
}
