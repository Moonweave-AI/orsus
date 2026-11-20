/** Turn deliverables (D3): the changed-files card with a Review action, and presented-file cards. Lands in `ui-deliverables`. */
import { Button, IconCheck } from '../../ds/index.ts'
import { IconDiff, IconFile, IconFileText } from '../ui-conversation/icons.tsx'
import { loc, useLang, useT } from '../../i18n/index.ts'
import type { ChangedFile, Presented } from '../../store/domains/conversation.ts'
import css from './deliverables.module.css'

export function ChangedFiles({ files, onReview, onOpen }: { files: ChangedFile[]; onReview: (path?: string) => void; onOpen: (path: string) => void }) {
  const t = useT()
  const add = files.reduce((n, f) => n + f.add, 0)
  const del = files.reduce((n, f) => n + f.del, 0)
  const reviewed = files.filter((f) => f.reviewed).length
  return (
    <section className={css.card} aria-label={t('conv.deliv.changed', { n: files.length })}>
      <div className={css.head}>
        <IconDiff size={16} /><strong>{t('conv.deliv.changed', { n: files.length })}</strong>
        <span className={css.stats}><span className={css.add}>+{add}</span><span className={css.del}>−{del}</span></span>
        <span className={css.spacer} />
        {reviewed > 0 && <span className={css.stats}>{t('conv.deliv.reviewed', { a: reviewed, b: files.length })}</span>}
        <Button size="sm" variant="secondary" onClick={() => { onReview() }}>{t('conv.deliv.review')}</Button>
      </div>
      {files.map((f) => (
        <button key={f.path} type="button" className={css.file} onClick={() => { onReview(f.path) }} onDoubleClick={() => { onOpen(f.path) }}>
          <span className={css.badge} data-s={f.status} aria-label={t('conv.deliv.status.' + f.status)}>{f.status}</span>
          <span className={css.path}>{f.path}</span>
          <span className={css.stats}><span className={css.add}>+{f.add}</span><span className={css.del}>−{f.del}</span></span>
          {f.reviewed && <span className={css.rev} aria-label={t('conv.deliv.markReviewed')}><IconCheck size={14} /></span>}
        </button>
      ))}
    </section>
  )
}

export function PresentedFileCard({ file, onOpen }: { file: Presented; onOpen: () => void }) {
  const t = useT(); const lang = useLang()
  return (
    <div className={css.presented}>
      <span className={css.ico}>{file.kind === 'md' ? <IconFileText size={18} /> : <IconFile size={18} />}</span>
      <span className={css.txt}><strong>{file.name}</strong><span>{loc(file.summary, lang)} · {file.size}</span></span>
      <Button size="sm" variant="secondary" onClick={onOpen}>{t('conv.deliv.open')}</Button>
    </div>
  )
}
