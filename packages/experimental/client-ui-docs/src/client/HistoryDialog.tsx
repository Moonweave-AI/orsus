/**
 * Version history of a page: who changed what, the blocks each version changed, version names, restore as a new
 * version, and undo of one agent change while later edits stay.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/HistoryDialog
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Pencil, RotateCcw, Undo2 } from 'lucide-react'
import { Button, ConfirmDialog, Dialog, EmptyState, QuietField, kit, isComposingKey, SkeletonRows } from '@moonweaveai/orsus-client-ui-primitives'
import { changeSegments } from './AgentChanges.tsx'
import type { DialogProps } from './Dialogs.tsx'
import { parseInline, serializeBlocks, type Block } from './markdown.ts'
import { ago, personOf } from './people.ts'
import type { DocEntity, DocRevision } from './types.ts'
import css from './Docs.module.css'

const { Badge, PersonAvatar, Segmented } = kit

/** Longest version name the Host stores. */
const NAME_LIMIT = 90

/** Readable text of one block: labels in place of links, and the source of blocks that hold no sentence. */
function blockText(block: Block): string {
  if (block.type === 'table' || block.type === 'rich' || block.type === 'divider') return serializeBlocks([block])
  return parseInline(block.text).map(part => part.kind === 'text' ? part.text : part.kind === 'math' ? part.tex : part.label).join('')
}

/**
 * Take one version's change out of the current text while everything written after it stays.
 * @param prior - Markdown before the change.
 * @param changed - Markdown the change left.
 * @param current - present Markdown.
 * @returns the text without the change, or null when a later edit touched the same blocks.
 */
export function withoutChange(prior: string, changed: string, current: string): string | null {
  const kept: Block[] = []
  const removed = new Set<number>()
  const insertedBefore = new Map<number, readonly Block[]>()
  for (const segment of changeSegments(changed, current)) {
    if (segment.changed) {
      insertedBefore.set(kept.length, segment.after)
      for (const [offset] of segment.before.entries()) removed.add(kept.length + offset)
    }
    kept.push(...segment.before)
  }
  const out: Block[] = []
  let index = 0
  for (const segment of changeSegments(prior, changed)) {
    for (const block of segment.after) {
      out.push(...insertedBefore.get(index) ?? [])
      if (segment.changed && removed.has(index)) return null
      if (!segment.changed && !removed.has(index)) out.push(block)
      index += 1
    }
    if (segment.changed) out.push(...segment.before)
  }
  out.push(...insertedBefore.get(index) ?? [])
  return serializeBlocks(out)
}

type Filter = 'all' | 'named' | 'agents'

/**
 * Render the version history of one page.
 * @param props - doc, people, and commands.
 * @returns the dialog.
 */
export function HistoryDialog({
  t, lang, now, commands, doc, people, report, onClose, viewOnly = false,
}: DialogProps & { readonly doc: DocEntity; readonly viewOnly?: boolean }): ReactNode {
  const [revisions, setRevisions] = useState<readonly DocRevision[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [asking, setAsking] = useState<'restore' | 'undo' | null>(null)
  const [naming, setNaming] = useState<string | null>(null)

  const load = useCallback(async (): Promise<readonly DocRevision[]> => {
    // Text still waiting for its pause belongs to the history and must not land on top of a restored version.
    await commands.flush()
    const outcome = await commands.run('listDocRevisions', { id: doc.id })
    return outcome.ok ? (outcome.value as { readonly revisions?: readonly DocRevision[] } | null)?.revisions ?? [] : []
  }, [commands, doc.id])
  useEffect(() => {
    let active = true
    void load().then((list) => {
      if (!active) return
      setRevisions(list)
      // The newest version is the page itself; the one before it is the first that can be restored.
      setSelectedId((list[1] ?? list[0])?.id ?? null)
    })
    return () => { active = false }
  }, [load])

  const all = revisions ?? []
  const authorOf = (revision: DocRevision): ReturnType<typeof personOf> => personOf(people, revision.authorId)
  const filtered = all.filter(revision => filter === 'named' ? revision.name !== undefined
    : filter === 'agents' ? authorOf(revision).kind === 'agent' : true)
  const selected = filtered.find(revision => revision.id === selectedId) ?? filtered[0]
  const priorOf = (revision: DocRevision): DocRevision | undefined => all[all.indexOf(revision) + 1]
  const changesOf = (revision: DocRevision): ReturnType<typeof changeSegments> =>
    changeSegments(priorOf(revision)?.text ?? '', revision.text).filter(segment => segment.changed)
  const summaryOf = (revision: DocRevision): string => {
    if (priorOf(revision) === undefined) return t('history.created')
    const count = changesOf(revision).reduce((sum, item) => sum + Math.max(item.before.length, item.after.length), 0)
    if (count === 0) return t('history.noDiff')
    return count === 1 ? t('history.changedOne') : t('history.changed', { count })
  }

  /** Show the version a restore or undo wrote. */
  const refresh = async (): Promise<void> => {
    commands.refreshBody()
    const list = await load()
    setRevisions(list)
    setSelectedId(list[0]?.id ?? null)
  }
  const restore = async (revision: DocRevision): Promise<void> => {
    setAsking(null)
    const outcome = await commands.run('restoreDocRevision', { id: doc.id, revisionId: revision.id })
    report(outcome, t('history.restored'))
    if (outcome.ok) await refresh()
  }
  const undo = async (revision: DocRevision): Promise<void> => {
    setAsking(null)
    const head = all.find(item => item.current)
    if (head === undefined) return
    const text = withoutChange(priorOf(revision)?.text ?? '', revision.text, head.text)
    if (text === null) { report({ ok: false, key: 'history.undoBlocked' }); return }
    const outcome = await commands.run('writeDoc', { id: doc.id, text, expectedHeadId: head.id })
    report(outcome, t('history.undone', { name: authorOf(revision).name }))
    if (outcome.ok) await refresh()
  }
  const rename = async (revision: DocRevision, typed: string): Promise<void> => {
    const name = typed.trim()
    setNaming(null)
    if (name === (revision.name ?? '')) return
    const outcome = await commands.run('nameDocRevision', { id: doc.id, revisionId: revision.id, name: name === '' ? null : name })
    report(outcome)
    if (outcome.ok) setRevisions(await load())
  }

  const detail = (revision: DocRevision): ReactNode => {
    const who = authorOf(revision)
    const changes = changesOf(revision)
    return (
      <div className={css.histDetail}>
        <div className={css.row}>
          <PersonAvatar id={who.id} name={who.name} kind={who.kind} avatar={who.avatar} size={24} presence />
          <span className={`${css.name} ${css.grow} ${css.trunc}`}>{`${who.name} · ${ago(lang, revision.createdAt, now)}`}</span>
          {who.kind === 'agent' ? <Badge>{t('person.agent')}</Badge> : null}
        </div>
        {naming === null ? (
          <div className={css.row}>
            <span className={`${css.caption} ${css.grow}`}>{revision.name === undefined ? t('history.unnamed') : t('history.named', { name: revision.name })}</span>
            {viewOnly ? null : <Button variant="ghost" size="xs" icon={<Pencil size={14} />} onClick={() => { setNaming(revision.name ?? '') }}>
              {t(revision.name === undefined ? 'history.nameIt' : 'history.rename')}
            </Button>}
          </div>
        ) : (
          <form className={css.row} onSubmit={(event) => { event.preventDefault(); void rename(revision, naming) }}
            onKeyDown={(event) => { if (event.key === 'Escape' && !isComposingKey(event)) { event.stopPropagation(); setNaming(null) } }}>
            <QuietField autoFocus size="sm" value={naming} maxLength={NAME_LIMIT} label={t('history.name')} onChange={setNaming} />
            <Button type="submit" variant="secondary" size="sm">{t('history.saveName')}</Button>
          </form>
        )}
        <div className={css.histDiff} aria-label={t('history.diff')}>
          {changes.length === 0 ? <span className={css.caption}>{t('history.noDiff')}</span> : null}
          {(['del', 'add'] as const).flatMap(kind => changes.flatMap(item => kind === 'del' ? item.before : item.after)
            .map((block, index) => (
              <div key={`${kind}${index}`} className={css.histLine} data-k={kind}>
                <span aria-hidden>{kind === 'add' ? '+' : '−'}</span><span>{blockText(block)}</span>
              </div>
            )))}
        </div>
        {viewOnly ? null : <div className={css.row}>
          <Button variant="primary" size="sm" icon={<RotateCcw size={16} />} disabled={revision.current} onClick={() => { setAsking('restore') }}>{t('history.restore')}</Button>
          {who.kind !== 'agent' ? null
            : <Button variant="secondary" size="sm" icon={<Undo2 size={16} />} onClick={() => { setAsking('undo') }}>{t('history.undo', { name: who.name })}</Button>}
        </div>}
        {asking === null ? null : (
          <ConfirmDialog
            danger={false}
            title={asking === 'restore' ? t('history.restoreAsk') : t('history.undoAsk', { name: who.name })}
            confirmLabel={t(asking === 'restore' ? 'history.restoreConfirm' : 'history.undoConfirm')}
            cancelLabel={t('cancel')}
            closeLabel={t('close')}
            onClose={() => { setAsking(null) }}
            onConfirm={() => { void (asking === 'restore' ? restore(revision) : undo(revision)) }}
          >
            {asking === 'restore' ? t('history.restoreDesc') : t('history.undoDesc', { name: who.name })}
          </ConfirmDialog>
        )}
      </div>
    )
  }

  return (
    <Dialog
      title={t('history.title', { title: doc.title })}
      description={t('history.desc')}
      size="lg"
      onClose={onClose}
      closeLabel={t('close')}
      footer={(
        <>
          <Segmented
            value={filter}
            onChange={setFilter}
            aria-label={t('menu.history')}
            items={[
              { id: 'all', label: t('history.all') },
              { id: 'named', label: t('history.namedOnly') },
              { id: 'agents', label: t('history.agents') },
            ]}
          />
          <span className={css.grow} />
          <Button variant="ghost" onClick={onClose}>{t('done')}</Button>
        </>
      )}
    >
      {revisions === null ? <SkeletonRows rows={4} avatar label={t('history.loading')} />
        : revisions.length === 0 ? <EmptyState compact illustration="history" title={t('history.emptyTitle')} body={t('history.emptyDesc')} />
          : selected === undefined ? (
            <EmptyState compact illustration="search-none" title={t('history.noMatchTitle')} body={t('history.noMatchDesc')}
              action={<Button variant="secondary" onClick={() => { setFilter('all') }}>{t('history.showAll')}</Button>} />
          ) : (
            <div className={css.histGrid}>
              <div className={css.histList} role="listbox" aria-label={t('menu.history')}>
                {filtered.map((revision) => {
                  const who = authorOf(revision)
                  return (
                    <button key={revision.id} type="button" role="option" aria-selected={selected.id === revision.id} className={css.histRow}
                      onClick={() => { setSelectedId(revision.id); setNaming(null) }}>
                      <PersonAvatar id={who.id} name={who.name} kind={who.kind} avatar={who.avatar} size={22} presence />
                      <span className={css.trashText}>
                        <span className={css.trunc}>
                          {revision.name ?? ago(lang, revision.createdAt, now)}
                          {revision.current ? <span className={css.histCurrent}> · {t('history.current')}</span> : null}
                        </span>
                        <span className={`${css.caption} ${css.trunc}`}>
                          {[who.name, ...(who.kind === 'agent' ? [t('person.agent')] : []), summaryOf(revision)].join(' · ')}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
              {detail(selected)}
            </div>
          )}
    </Dialog>
  )
}
