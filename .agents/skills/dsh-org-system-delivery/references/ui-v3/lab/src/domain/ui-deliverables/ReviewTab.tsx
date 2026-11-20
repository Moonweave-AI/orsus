/** ReviewTab (D3, right sidebar): per-file diff review with reviewed marks and Accept all. Lands in `ui-deliverables`. */
import { useState } from 'react'
import { DiffBlock } from '@prim/DiffBlock.tsx'
import { Button, Checkbox, EmptyState, IconCheck, ProgressBar, cx } from '../../ds/index.ts'
import { IconDiff } from '../ui-conversation/icons.tsx'
import { useDiffLabels } from '../ui-tool/labels.ts'
import { useT } from '../../i18n/index.ts'
import type { ChangedFile } from '../../store/domains/conversation.ts'
import css from './deliverables.module.css'

export function ReviewTab({ files, initial, onMark, onAcceptAll }: { files: ChangedFile[]; initial?: string | undefined; onMark: (path: string, reviewed: boolean) => void; onAcceptAll: () => void }) {
  const t = useT(); const labels = useDiffLabels()
  const [active, setActive] = useState<string | undefined>(initial ?? files[0]?.path)
  if (files.length === 0) return <EmptyState compact icon={<IconDiff size={20} />} title={t('conv.review.empty')} body={t('conv.review.emptyBody')} />
  const reviewed = files.filter((f) => f.reviewed).length
  const cur = files.find((f) => f.path === active) ?? files[0] as ChangedFile
  return (
    <div className={css.review}>
      <div className={css.rvHead}>
        <span>{t('conv.deliv.reviewed', { a: reviewed, b: files.length })}</span>
        <span className={css.rvBar}><ProgressBar value={Math.round((reviewed / files.length) * 100)} tone="success" label={t('conv.tab.review')} /></span>
        <span className={css.spacer} />
        <Button size="sm" variant="primary" icon={<IconCheck size={14} />} disabled={reviewed === files.length} onClick={onAcceptAll}>{t('conv.review.acceptAll')}</Button>
      </div>
      <div className={css.rvBody}>
        {files.map((f) => (
          <div key={f.path} className={cx(css.rvFile)} data-active={f.path === cur.path ? '' : undefined}>
            <button type="button" className={css.pickBtn} onClick={() => { setActive(f.path) }}>
              <span className={css.badge} data-s={f.status}>{f.status}</span><span className={css.path}>{f.path}</span>
              <span className={css.stats}><span className={css.add}>+{f.add}</span><span className={css.del}>−{f.del}</span></span>
            </button>
            <Checkbox checked={!!f.reviewed} onChange={(v) => { onMark(f.path, v) }} label={t('conv.deliv.markReviewed')} hideLabel />
          </div>
        ))}
        <div className={css.rvDiff}><DiffBlock diffs={[{ path: cur.path, oldText: cur.status === 'A' ? null : cur.oldText, newText: cur.newText }]} labels={labels} maxLines={40} /></div>
      </div>
    </div>
  )
}
