/** The answer to a question asked on Summary: the grounded text, its evidence, conflicts and gaps. */
import type { ReactElement } from 'react'
import { Tag, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerFact, MemoryExplorerTraceResult } from '../../../types.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { scopeLabel } from './data.ts'
import { Glyph, LabIcons } from './glyph.tsx'
import css from './MemoryPage.module.css'

/**
 * Render one question answer.
 * @param props - the trace result, the facts it may cite and the dismiss and open callbacks.
 * @returns the answer region.
 */
export function Answer({ t, scopeNames, answer, limited, byId, onDismiss, onOpenFact }: {
  readonly t: KnowledgeTranslate
  readonly scopeNames: Readonly<Record<string, string>> | undefined
  readonly answer: MemoryExplorerTraceResult
  readonly limited: boolean
  readonly byId: ReadonlyMap<string, MemoryExplorerFact>
  readonly onDismiss: () => void
  readonly onOpenFact: (factId: string) => void
}): ReactElement {
  const evidence = answer.evidenceFacts ?? []
  const counter = [...new Set(answer.contradictions.flatMap(item => item.facts.filter(id => id !== item.preferred)))]
    .flatMap((id) => {
      const fact = byId.get(id)
      return fact === undefined ? [] : [fact]
    })
  const gaps = answer.unresolvedGaps ?? []
  return (
    <div className={css.answer} role="region" aria-label={t('memory.page.answerRegion')}>
      <div className={css.badges}>
        <span className={css.captionStrong} data-tone="secondary">{t('memory.page.answerTitle')}</span>
        {limited && <Tag tone="warning">{t('memory.page.limited')}</Tag>}
        <span className={css.trailing}>{t('memory.page.latencyMs', { ms: Math.round(answer.durationMs) })}</span>
        <kit.IconButton icon={LabIcons.close} size="xs" label={t('memory.page.dismissAnswer')} onClick={onDismiss} />
      </div>
      {answer.abstentionRequired === true || answer.answer === undefined
        ? <p className={css.uiReg}>{t('memory.page.abstain')}</p>
        : <p className={css.statement}>{answer.answer}</p>}
      {evidence.length > 0 && (
        <div className={css.answerSection}>
          <span className={css.captionStrong}>{t('memory.page.evidence', { count: evidence.length })}</span>
          {evidence.map(item => (
            <button key={item.factId} type="button" className={css.answerCite} onClick={() => { onOpenFact(item.factId) }}>
              <span className={css.grow}><span className={css.caption} data-tone="primary">{item.statement}</span></span>
              <span className={css.mono}>
                {byId.get(item.factId)?.sourceTitle
                  ?? scopeLabel(t, scopeNames, byId.get(item.factId)?.scopeLayer, byId.get(item.factId)?.scopeId)}
              </span>
            </button>
          ))}
        </div>
      )}
      {counter.length > 0 && (
        <div className={css.answerSection}>
          <span className={css.captionStrong}>{t('memory.page.conflicting')}</span>
          {counter.map(fact => (
            <div key={fact.id} className={css.counter}>
              <Glyph name="git-merge" size={14} />
              <span className={css.caption} data-tone="secondary">{fact.statement}</span>
            </div>
          ))}
        </div>
      )}
      {gaps.length > 0 && (
        <div className={css.gaps} role="status">
          <span className={css.captionStrong} data-tone="primary">{t('memory.page.missing', { count: gaps.length })}</span>
          <ul>{gaps.map(gap => <li key={gap} className={css.caption} data-tone="secondary">{gap}</li>)}</ul>
        </div>
      )}
    </div>
  )
}
