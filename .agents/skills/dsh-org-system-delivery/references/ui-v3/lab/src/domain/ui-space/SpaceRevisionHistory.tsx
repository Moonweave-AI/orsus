/** SpaceRevisionHistory: revision list with a block-level diff of the selected change and restore. */
import { useMemo, useState } from 'react'
import { Avatar, Button, EmptyState, IconHistory, Sheet, confirm, toast } from '../../ds/index.ts'
import { actions, usePeople, useStore, type Block, type Page, type Revision } from '../../store/index.ts'
import { loc as locText, relativeTime, useLang, useT } from '../../i18n/index.ts'
import { reportError } from '../../screens/space/model.ts'
import css from './panels.module.css'

type Line = { kind: 'add' | 'del' | 'same' | 'chg'; before?: Block; after?: Block }
const plain = (b: Block | undefined, lang: 'en' | 'zh'): string => (b ? (b.type === 'table' ? (b.rows ?? []).map((r) => r.join(' | ')).join('\n') : b.type === 'divider' ? '---' : locText(b.text, lang)) : '')

/** Block-level diff keyed by block id. */
export function diffBlocks(before: Block[], after: Block[], lang: 'en' | 'zh'): Line[] {
  const out: Line[] = []
  const bMap = new Map(before.map((b) => [b.id, b]))
  const aIds = new Set(after.map((b) => b.id))
  for (const a of after) {
    const b = bMap.get(a.id)
    if (!b) out.push({ kind: 'add', after: a })
    else if (plain(a, lang) !== plain(b, lang) || a.type !== b.type || a.done !== b.done) out.push({ kind: 'chg', before: b, after: a })
    else out.push({ kind: 'same', after: a })
  }
  for (const b of before) if (!aIds.has(b.id)) out.push({ kind: 'del', before: b })
  return out
}

export function SpaceRevisionHistory({ page, open, onClose, readOnly = false }: { page: Page; open: boolean; onClose: () => void; readOnly?: boolean }) {
  const t = useT()
  const lang = useLang()
  const people = usePeople()
  const revs = useStore((s) => s.revisions[page.id])
  const list = useMemo<Revision[]>(() => revs ?? [], [revs])
  const [sel, setSel] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const idx = Math.max(0, list.findIndex((r) => r.id === sel))
  const rev = list[idx]
  const name = (id: string): string => { const p = people.find((x) => x.id === id); return p ? locText(p.name, lang) : t('space.comments.someone') }
  const after = rev ? (idx === 0 ? page : (list[idx - 1]?.before as Page)) : undefined
  const before = rev?.before as Page | undefined
  const lines = useMemo(() => (before && after ? diffBlocks(before.blocks, after.blocks, lang) : []), [before, after, lang])
  const changed = lines.filter((l) => l.kind !== 'same')
  const same = lines.length - changed.length
  const titleChanged = before && after && locText(before.title, lang) !== locText(after.title, lang)
  const restore = async (): Promise<void> => {
    if (!rev) return
    const ok = await confirm({ title: t('space.history.restoreTitle'), body: t('space.history.restoreBody'), confirmLabel: t('space.history.restore') })
    if (!ok) return
    setBusy(true)
    try { await actions.space.restorePageRevision(page.id, rev.id); toast({ title: t('space.history.restored'), tone: 'success' }); onClose() } catch (e) { reportError(e) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={t('space.history.title')} subtitle={t('space.history.count', { n: list.length })} width={520}
      footer={rev ? <Button variant="primary" loading={busy} disabled={readOnly} onClick={() => { void restore() }}>{t('space.history.restore')}</Button> : undefined}>
      {list.length === 0 ? <EmptyState compact icon={<IconHistory size={20} />} title={t('space.history.empty')} body={t('space.history.emptyBody')} /> : (
        <div className={css.history}>
          <ul className={css.revList} aria-label={t('space.history.title')}>
            {list.map((r, i) => (
              <li key={r.id}><button type="button" aria-current={i === idx ? 'true' : undefined} className={css.revBtn} onClick={() => { setSel(r.id) }}>
                <Avatar kind="human" name={name(r.actorId)} size={20} />
                <span className={css.revText}><strong>{locText(r.summary, lang)}</strong><span className={css.muted}>{name(r.actorId)} · {relativeTime(r.at, lang)}</span></span>
                {i === 0 && <span className={css.latest}>{t('space.history.current')}</span>}
              </button></li>))}
          </ul>
          <section className={css.diff} aria-label={t('space.history.diff')}>
            <h3 className={css.h3}>{t('space.history.changes')}</h3>
            {titleChanged && <div className={css.diffTitle}><del>{locText(before?.title, lang)}</del><ins>{locText(after?.title, lang)}</ins></div>}
            {changed.length === 0 && !titleChanged && <p className={css.muted}>{t('space.history.noBlockChanges')}</p>}
            {changed.map((l, i) => (
              <div key={i} className={css.diffLine} data-kind={l.kind}>
                <span className={css.sign} aria-label={t(`space.history.${l.kind}`)}>{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : '~'}</span>
                <div>{l.kind === 'chg' && l.before && l.after && l.before.type !== l.after.type && <em className={css.muted}>{t('space.history.retyped', { from: t(`space.block.${l.before.type}`), to: t(`space.block.${l.after.type}`) })}</em>}{l.kind === 'chg' && <del>{plain(l.before, lang)}</del>}<span>{plain(l.kind === 'del' ? l.before : l.after, lang) || t('space.history.emptyBlock')}</span></div>
              </div>))}
            {same > 0 && <p className={css.muted}>{t('space.history.unchanged', { n: same })}</p>}
          </section>
        </div>)}
    </Sheet>
  )
}
