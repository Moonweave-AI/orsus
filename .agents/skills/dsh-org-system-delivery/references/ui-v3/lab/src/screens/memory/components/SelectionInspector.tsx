/**
 * Contextual Multi-Selection Inspector (`SelectionInspector.tsx`).
 * Section 05.2: Type breakdown counts and focused batch operations.
 */
import { useMemo } from 'react'
import { toast } from '../../../ds/index.ts'
import { useT } from '../../../i18n/index.ts'
import { actions } from '../../../store/index.ts'
import { LucideIcon, iconForObjectKind } from '../design/icons.tsx'
import type { GraphNodeData, MemoryDataset, UnifiedNodeType } from '../state/memoryStore.ts'
import { selectionStore } from '../state/selectionStore.ts'
import css from './workspace.module.css'

export interface SelectionInspectorProps {
  readonly ids: readonly string[]
  readonly dataset: MemoryDataset
}

export function SelectionInspector({ ids, dataset }: SelectionInspectorProps) {
  const t = useT()
  const nodes = useMemo(
    () => ids.map((id) => dataset.nodeById.get(id)).filter((n): n is GraphNodeData => Boolean(n)),
    [ids, dataset],
  )

  const breakdown = useMemo(() => {
    const map = new Map<UnifiedNodeType, number>()
    for (const n of nodes) {
      map.set(n.objectType, (map.get(n.objectType) ?? 0) + 1)
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1])
  }, [nodes])

  const recordIds = nodes.map((n) => n.recordId).filter((x): x is string => Boolean(x))

  const runBatch = (op: 'pin' | 'pause' | 'archive'): void => {
    if (recordIds.length === 0) return
    if (op === 'pin') {
      for (const id of recordIds) void actions.memoryStudio.togglePin(id)
    } else {
      void actions.memoryStudio.batchAction(recordIds, op)
    }
    selectionStore.clearSelection(false)
    toast({ title: t('memory.batch.selected', { n: recordIds.length }), tone: 'success' })
  }

  return (
    <div className={css.inspectorScroll}>
      <div className={css.inspIdentity}>
        <span className={css.inspIconBox}>
          <LucideIcon name="layers" size={20} />
        </span>
        <div className={css.inspTitles}>
          <h2 className={css.inspObjectTitle}>{t('memory.inspector.selectionDetails', { n: nodes.length })}</h2>
          <span className={css.inspSub}>
            {breakdown.length > 1
              ? t('memory.inspector.mixedTypes')
              : breakdown[0]
                ? t(`memory.kind.${breakdown[0][0]}`)
                : ''}
          </span>
        </div>
      </div>

      <section className={css.inspSection}>
        <div className={css.inspSectionHead}>
          <h3 className={css.inspSectionTitle}>{t('memory.inspector.properties')}</h3>
        </div>
        <dl className={css.propList}>
          {breakdown.map(([kind, count]) => (
            <div key={kind} className={css.propRow}>
              <dt className={css.propKey} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <LucideIcon name={iconForObjectKind(kind)} size={13} />
                <span>{t(`memory.kind.${kind}`)}</span>
              </dt>
              <dd className={`${css.propVal} ${css.propMono}`}>{count}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className={css.inspSection}>
        <div className={css.inspSectionHead}>
          <h3 className={css.inspSectionTitle}>{t('memory.inspector.selectionActions')}</h3>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {recordIds.length > 0 && (
            <>
              <button type="button" className={css.actionBtn} onClick={() => { runBatch('pin') }}>
                <LucideIcon name="pin" size={14} />
                <span>{t('memory.batch.pin')}</span>
              </button>
              <button type="button" className={css.actionBtn} onClick={() => { runBatch('pause') }}>
                <LucideIcon name="pause" size={14} />
                <span>{t('memory.batch.pause')}</span>
              </button>
              <button type="button" className={`${css.actionBtn} ${css.actionBtnDanger}`} onClick={() => { runBatch('archive') }}>
                <LucideIcon name="archive" size={14} />
                <span>{t('memory.batch.archive')}</span>
              </button>
            </>
          )}
          <button type="button" className={css.actionBtn} onClick={() => { selectionStore.clearSelection(true) }}>
            <LucideIcon name="x" size={14} />
            <span>{t('memory.inspector.clearSelection')}</span>
          </button>
        </div>
      </section>
    </div>
  )
}
