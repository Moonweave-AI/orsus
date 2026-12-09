/**
 * Contextual Relationship Inspector (`EdgeInspector.tsx`).
 * Section 05.2 + Cosmograph 2.6 + Kumu: Directed triple with clickable endpoints,
 * relationship properties, validity window, and traceable evidence records.
 */
import { useLang, useT } from '../../../i18n/index.ts'
import { LucideIcon } from '../design/icons.tsx'
import type { GraphEdgeData, GraphNodeData, MemoryDataset } from '../state/memoryStore.ts'
import { graphStore } from '../state/graphStore.ts'
import { selectionStore } from '../state/selectionStore.ts'
import css from './workspace.module.css'

export interface EdgeInspectorProps {
  readonly edge: GraphEdgeData
  readonly dataset: MemoryDataset
}

function formatDate(ts: number, lang: 'en' | 'zh'): string {
  return new Date(ts).toLocaleDateString(lang === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

export function EdgeInspector({ edge, dataset }: EdgeInspectorProps) {
  const t = useT()
  const lang = useLang()
  const sourceNode = dataset.nodeById.get(edge.source)
  const targetNode = dataset.nodeById.get(edge.target)
  const evidenceNodes = edge.evidenceIds
    .map((id) => dataset.nodeById.get(id))
    .filter((n): n is GraphNodeData => Boolean(n))

  const jumpTo = (id: string): void => {
    selectionStore.selectNode(id, true)
    graphStore.focusNode(id)
  }

  return (
    <div className={css.inspectorScroll}>
      <div className={css.inspIdentity}>
        <span className={css.inspIconBox}>
          <LucideIcon name="git-branch" size={20} />
        </span>
        <div className={css.inspTitles}>
          <h2 className={css.inspObjectTitle}>{edge.predicate}</h2>
          <span className={css.inspSub}>{t('memory.inspector.directedRel')}</span>
        </div>
      </div>

      {/* Directed Triple */}
      <div className={css.tripleBox}>
        {sourceNode && (
          <button type="button" className={css.tripleNodeBtn} onClick={() => { jumpTo(sourceNode.id) }}>
            <LucideIcon name={sourceNode.icon} size={14} />
            <span>{sourceNode.title}</span>
          </button>
        )}
        <span className={css.triplePredicate}>↓ {edge.predicate}</span>
        {targetNode && (
          <button type="button" className={css.tripleNodeBtn} onClick={() => { jumpTo(targetNode.id) }}>
            <LucideIcon name={targetNode.icon} size={14} />
            <span>{targetNode.title}</span>
          </button>
        )}
      </div>

      <section className={css.inspSection}>
        <div className={css.inspSectionHead}>
          <h3 className={css.inspSectionTitle}>{t('memory.inspector.properties')}</h3>
        </div>
        <dl className={css.propList}>
          <div className={css.propRow}>
            <dt className={css.propKey}>{t('memory.inspector.prop.type')}</dt>
            <dd className={css.propVal}>{t(`memory.rel.${edge.relationKind}`)}</dd>
          </div>
          <div className={css.propRow}>
            <dt className={css.propKey}>{t('memory.inspector.prop.source')}</dt>
            <dd className={css.propVal}>{edge.explicit ? (lang === 'zh' ? '显式声明' : 'Explicit') : (lang === 'zh' ? '语义推断' : 'Derived')}</dd>
          </div>
          <div className={css.propRow}>
            <dt className={css.propKey}>{t('memory.inspector.prop.validity')}</dt>
            <dd className={css.propVal}>
              {formatDate(edge.validFrom, lang)} → {edge.invalidAt ? formatDate(edge.invalidAt, lang) : t('memory.inspector.present')}
            </dd>
          </div>
        </dl>
      </section>

      <section className={css.inspSection}>
        <div className={css.inspSectionHead}>
          <h3 className={css.inspSectionTitle}>{t('memory.inspector.evidence')}</h3>
          <span className={css.inspSectionCount}>{t('memory.inspector.evidenceCount', { n: evidenceNodes.length })}</span>
        </div>
        {evidenceNodes.length === 0 ? (
          <p className={css.fieldHint}>{t('memory.inspector.noSources')}</p>
        ) : (
          <div className={css.connList}>
            {evidenceNodes.map((n) => (
              <button
                key={n.id}
                type="button"
                className={css.sourceRow}
                onClick={() => { jumpTo(n.id) }}
              >
                <span style={{ color: 'var(--mem-tertiary)', marginTop: 2 }}>
                  <LucideIcon name={n.icon} size={14} />
                </span>
                <span className={css.sourceMeta}>
                  <span className={css.sourceTitle}>{n.title}</span>
                  <span className={css.sourceSub}>{n.summary}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
