/** SpaceComments: page comment thread in a sheet, with resolve / reopen, an open-or-resolved filter and a composer. */
import { useState } from 'react'
import { Avatar, Button, EmptyState, IconCheck, IconRestore, Segmented, Sheet, TextArea } from '../../ds/index.ts'
import { IconComment } from './icons.tsx'
import { actions, usePeople, type Page } from '../../store/index.ts'
import { loc as locText, relativeTime, useLang, useT } from '../../i18n/index.ts'
import { reportError } from '../../screens/space/model.ts'
import css from './panels.module.css'

export function SpaceComments({ page, open, onClose, readOnly = false }: { page: Page; open: boolean; onClose: () => void; readOnly?: boolean }) {
  const t = useT()
  const lang = useLang()
  const people = usePeople()
  const [view, setView] = useState<'open' | 'resolved'>('open')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const name = (id: string): string => { const p = people.find((x) => x.id === id); return p ? locText(p.name, lang) : t('space.comments.someone') }
  const openN = page.comments.filter((c) => !c.resolved).length
  const list = page.comments.filter((c) => (view === 'open' ? !c.resolved : c.resolved === true))
  const send = async (): Promise<void> => {
    if (!draft.trim() || busy) return
    setBusy(true)
    try { await actions.space.addComment(page.id, draft.trim()); setDraft('') } catch (e) { reportError(e, () => { void send() }) } finally { setBusy(false) }
  }
  const resolve = async (id: string, resolved: boolean): Promise<void> => { try { await actions.spaceExt.resolveComment(page.id, id, resolved) } catch (e) { reportError(e, () => { void resolve(id, resolved) }) } }
  return (
    <Sheet open={open} onClose={onClose} title={t('space.comments.title')} subtitle={t('space.comments.open', { n: openN })}
      footer={readOnly ? undefined : (
        <div className={css.composer}>
          <TextArea rows={2} value={draft} placeholder={t('space.comments.placeholder')} aria-label={t('space.comments.title')} onChange={(e) => { setDraft(e.target.value) }} onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void send() }} />
          <div className={css.composerBar}><span className={css.muted}>{t('space.comments.hint')}</span><Button variant="primary" size="sm" loading={busy} disabled={!draft.trim()} onClick={() => { void send() }}>{t('space.comments.send')}</Button></div>
        </div>)}>
      <Segmented value={view} onChange={(v) => { setView(v) }} label={t('space.comments.title')} options={[{ value: 'open', label: t('space.comments.filterOpen', { n: openN }) }, { value: 'resolved', label: t('space.comments.filterResolved', { n: page.comments.length - openN }) }]} />
      {list.length === 0
        ? <EmptyState compact icon={<IconComment size={20} />} title={view === 'open' ? t('space.comments.none') : t('space.comments.noneResolved')} body={view === 'open' ? t('space.comments.noneBody') : undefined} />
        : <ul className={css.comments}>{list.map((c) => (
          <li key={c.id} data-resolved={c.resolved ? '' : undefined}>
            <Avatar kind={c.authorId.startsWith('a-') ? 'agent' : 'human'} name={name(c.authorId)} size={24} />
            <div className={css.cBody}>
              <div className={css.cHead}><strong>{name(c.authorId)}</strong><span className={css.muted}>{relativeTime(c.at, lang)}</span></div>
              <p>{locText(c.body, lang)}</p>
              <Button size="sm" variant="ghost" icon={c.resolved ? <IconRestore size={14} /> : <IconCheck size={14} />} disabled={readOnly} onClick={() => { void resolve(c.id, !c.resolved) }}>{c.resolved ? t('space.comments.reopen') : t('space.comments.resolve')}</Button>
            </div>
          </li>))}</ul>}
    </Sheet>
  )
}
