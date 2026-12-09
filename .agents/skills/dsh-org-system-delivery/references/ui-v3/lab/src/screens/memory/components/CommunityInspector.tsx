/**
 * Contextual Community Inspector (`CommunityInspector.tsx`).
 * Section 05.2: Detected community summary, node/connection counts, clickable representative concepts.
 */
import { useT } from '../../../i18n/index.ts'
import { LucideIcon } from '../design/icons.tsx'
import type { CommunityData, GraphNodeData, MemoryDataset } from '../state/memoryStore.ts'
import { graphStore } from '../state/graphStore.ts'
import { selectionStore } from '../state/selectionStore.ts'
import css from './workspace.module.css'

export interface CommunityInspectorProps {
  readonly community: CommunityData
  readonly dataset: MemoryDataset
}

export function CommunityInspector({ community, dataset }: CommunityInspectorProps) {
  const t = useT()
  const reps = community.representativeIds
    .map((id) => dataset.nodeById.get(id))
    .filter((n): n is GraphNodeData => Boolean(n))

  return (
    <div className={css.inspectorScroll}>
      <div className={css.inspIdentity}>
        <span className={css.inspIconBox}>
          <LucideIcon name="folder" size={20} />
        </span>
        <div className={css.inspTitles}>
          <h2 className={css.inspObjectTitle}>{community.label}</h2>
          <span className={css.inspSub}>{t('memory.inspector.detectedCommunity')}</span>
        </div>
      </div>

      <p className={css.inspBody}>{community.summary}</p>

      <button
        type="button"
        className={css.inspPrimaryAction}
        onClick={() => {
          selectionStore.setSection(`comm:${community.id}`)
        }}
      >
        <LucideIcon name="filter" size={14} />
        <span>{t('memory.inspector.filterCommunity')}</span>
      </button>

      <section className={css.inspSection}>
        <div className={css.inspSectionHead}>
          <h3 className={css.inspSectionTitle}>{t('memory.inspector.properties')}</h3>
        </div>
        <dl className={css.propList}>
          <div className={css.propRow}>
            <dt className={css.propKey}>{t('memory.inspector.prop.nodes')}</dt>
            <dd className={`${css.propVal} ${css.propMono}`}>{community.nodeIds.length.toLocaleString()}</dd>
          </div>
          <div className={css.propRow}>
            <dt className={css.propKey}>{t('memory.inspector.prop.connections')}</dt>
            <dd className={`${css.propVal} ${css.propMono}`}>{community.edgeCount.toLocaleString()}</dd>
          </div>
        </dl>
      </section>

      <section className={css.inspSection}>
        <div className={css.inspSectionHead}>
          <h3 className={css.inspSectionTitle}>{t('memory.inspector.repConcepts')}</h3>
          <span className={css.inspSectionCount}>{reps.length}</span>
        </div>
        <div className={css.connList}>
          {reps.map((n) => (
            <button
              key={n.id}
              type="button"
              className={css.connRow}
              onClick={() => {
                selectionStore.selectNode(n.id, true)
                graphStore.focusNode(n.id)
              }}
            >
              <span className={css.connName}>
                <LucideIcon name={n.icon} size={14} />
                <span className={css.connNameText}>{n.title}</span>
              </span>
              <span className={css.connRel}>{n.degree}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}
