/**
 * 'Please check' inline review cards on Summary (disputed/conflicting facts, low-confidence memories,
 * and learned procedures waiting for review, answered in place) plus full Review queue view.
 */

import { useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Button, IconButton, Menu, Tag, type MenuEntry } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  MemoryExplorerFact,
  MemoryExplorerGovernanceItem,
  MemoryExplorerProceduralSkill,
  MemoryExplorerResolveGovernanceRequest,
  MemoryExplorerReviewProcedureRequest,
} from '../../../types.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { conflictChoices, reasonText } from '../conflict-choices.ts'
import { MemoryIcon, memoryGlyph } from '../design/icons.tsx'
import { scopeLabel, shortDate } from './data.ts'
import { ConflictReplacement, ReplaceEditor } from './ReplaceEditor.tsx'
import css from './MemoryPage.module.css'

/** Props of {@link PleaseCheckSection}. */
export interface PleaseCheckSectionProps {
  readonly t: KnowledgeTranslate
  readonly items: readonly MemoryExplorerGovernanceItem[]
  readonly lowConfidenceFacts: readonly MemoryExplorerFact[]
  readonly pendingProcedures: readonly MemoryExplorerProceduralSkill[]
  readonly scopeNames?: Readonly<Record<string, string>> | undefined
  readonly onResolveGovernance: (
    itemId: string,
    action: MemoryExplorerResolveGovernanceRequest['action'],
    statement?: string,
    report?: (message: string) => boolean,
  ) => Promise<boolean>
  readonly onReviewProcedure: (
    procedureId: string,
    decision: MemoryExplorerReviewProcedureRequest['decision'],
    replacementSteps?: readonly string[],
  ) => Promise<boolean>
  readonly onVerifyFact: (factId: string) => void
  readonly onCorrectFact: (factId: string, statement: string, tags: readonly string[]) => Promise<boolean>
  readonly onForgetFact: (factId: string) => void
}

/**
 * Render the 'Please check' inline review section on the Summary tab, matching `06-memory.png`.
 * @param props - pending governance items, unverified facts, candidate procedures, and in-place handlers.
 * @returns section element, or null when nothing awaits review.
 */
export function PleaseCheckSection({
  t,
  items,
  lowConfidenceFacts,
  pendingProcedures,
  scopeNames,
  onResolveGovernance,
  onReviewProcedure,
  onVerifyFact,
  onCorrectFact,
  onForgetFact,
}: PleaseCheckSectionProps): ReactElement | null {
  const [showAll, setShowAll] = useState(false)
  const total = items.length + lowConfidenceFacts.length + pendingProcedures.length
  if (total === 0) return null

  const cap = showAll ? total : 2
  let remaining = cap
  const shownItems = items.slice(0, remaining)
  remaining = Math.max(0, remaining - shownItems.length)
  const shownProcs = pendingProcedures.slice(0, remaining)
  remaining = Math.max(0, remaining - shownProcs.length)
  const shownFacts = lowConfidenceFacts.slice(0, remaining)

  return (
    <section className={css.summarySection} aria-label={t('memory.summary.pleaseCheck')} data-please-check="">
      <div className={css.sectionHead}>
        <h2 className={css.sectionTitle}>
          {t('memory.summary.pleaseCheck')}
          <span className={css.sectionCount}>{total}</span>
        </h2>
        {total > 2 && (
          <Button size="sm" variant="ghost" onClick={() => { setShowAll(v => !v) }}>
            {showAll ? t('memory.summary.showFewer') : t('memory.summary.checkAll')}
          </Button>
        )}
      </div>

      <div className={css.checkStack}>
        {shownItems.map(item => (
          <InlineGovernanceCheckCard
            key={item.id}
            t={t}
            item={item}
            scopeNames={scopeNames}
            onResolve={onResolveGovernance}
          />
        ))}
        {shownProcs.map(skill => (
          <InlineProcedureCheckCard
            key={skill.procedureId}
            t={t}
            skill={skill}
            scopeNames={scopeNames}
            onReview={onReviewProcedure}
          />
        ))}
        {shownFacts.map(fact => (
          <InlineLowConfidenceCard
            key={fact.id}
            t={t}
            fact={fact}
            onVerify={() => { onVerifyFact(fact.id) }}
            onCorrect={stmt => onCorrectFact(fact.id, stmt, fact.tags ?? [])}
            onForget={() => { onForgetFact(fact.id) }}
          />
        ))}
      </div>
    </section>
  )
}

function InlineGovernanceCheckCard({ t, item, scopeNames, onResolve }: {
  readonly t: KnowledgeTranslate
  readonly item: MemoryExplorerGovernanceItem
  readonly scopeNames: Readonly<Record<string, string>> | undefined
  readonly onResolve: PleaseCheckSectionProps['onResolveGovernance']
}): ReactElement {
  const [editing, setEditing] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const lockRef = useRef(false)

  const run = async (
    action: MemoryExplorerResolveGovernanceRequest['action'],
    statement?: string,
    report?: (message: string) => boolean,
  ): Promise<boolean> => {
    if (lockRef.current) return false
    lockRef.current = true
    setBusy(true)
    try {
      return await onResolve(item.id, action, statement, report)
    } finally {
      lockRef.current = false
      setBusy(false)
    }
  }

  const skill = item.skillContract
  if (skill !== undefined) {
    return (
      <div className={css.checkCard} data-governance-item={item.id}>
        <div className={css.checkMain}>
          <strong className={css.checkTitle}>{skill.goalType}</strong>
          <div className={css.checkWasIs}>
            <span>{t('memory.review.skillContract')}</span>
            {skill.steps.length > 0 && <span className={css.caption}>{skill.steps.slice(0, 2).join(' → ')}</span>}
          </div>
        </div>
        <div className={css.checkActions}>
          <Button size="md" variant="primary" disabled={busy} onClick={() => { void run('approve') }}>
            {t('memory.page.approve')}
          </Button>
          <Button size="md" variant="secondary" disabled={busy} onClick={() => { void run('reject') }}>
            {t('memory.page.reject')}
          </Button>
        </div>
      </div>
    )
  }

  const choices = conflictChoices(item)
  const title = item.candidateStatement ?? item.existingStatement ?? item.entity ?? t('memory.page.conflict')
  const cite = item.sourceCitations?.[0]?.ref
  const scope = scopeLabel(t, scopeNames, item.scopeLayer, item.scopeId)
  const metaParts = [cite, scope, shortDate(t, item.createdAt)].filter(p => p !== undefined && p.length > 0)

  const menuItems: readonly MenuEntry[] = choices.map(c => ({
    id: c.id,
    label: t(c.label),
  }))

  const hasBoth = item.existingStatement !== undefined && item.candidateStatement !== undefined
  const noAction: MemoryExplorerResolveGovernanceRequest['action'] = item.existingStatement !== undefined
    ? 'keep-existing'
    : 'reject'

  return (
    <div className={css.checkCard} data-governance-item={item.id}>
      <div className={css.checkMain}>
        {!hasBoth && <strong className={css.checkTitle}>{title}</strong>}
        <div className={css.checkWasIs}>
          {hasBoth ? (
            <>
              <s className={css.wasText}>{item.existingStatement}</s>
              <MemoryIcon name="arrow-right" size={14} />
              <b className={css.isText}>{item.candidateStatement}</b>
            </>
          ) : (
            <span className={css.caption}>{reasonText(t, item.reason)}</span>
          )}
          {metaParts.length > 0 && <span className={css.checkMeta}>{metaParts.join(' · ')}</span>}
        </div>
        <ConflictReplacement
          t={t}
          item={item}
          open={editing}
          onClose={() => { setEditing(false) }}
          onSave={async (statement, stillOpen) => {
            let failure: string | undefined
            const ok = await run('approve', statement, (msg) => {
              if (!stillOpen()) return false
              failure = msg
              return true
            })
            return ok ? undefined : (failure ?? t('error.generic'))
          }}
        />
      </div>

      <div className={css.checkActions}>
        <Button size="md" variant="primary" disabled={busy} onClick={() => { void run('approve') }}>
          {t('memory.summary.yesKeep')}
        </Button>
        <Button size="md" variant="secondary" disabled={busy} onClick={() => { void run(noAction) }}>
          {t('memory.summary.noKeepOld')}
        </Button>
        <Menu
          open={menuOpen}
          onClose={() => { setMenuOpen(false) }}
          portal
          align="end"
          items={menuItems}
          onSelect={(id) => {
            setMenuOpen(false)
            if (id === 'edit') {
              setEditing(true)
              return
            }
            const picked = choices.find(c => c.id === id)
            if (picked !== undefined && picked.id !== 'edit') void run(picked.action)
          }}
          anchor={
            <IconButton
              icon={memoryGlyph('more-horizontal')}
              label={t('memory.fact.more')}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => { setMenuOpen(o => !o) }}
            />
          }
        />
      </div>
    </div>
  )
}

function InlineProcedureCheckCard({ t, skill, scopeNames, onReview }: {
  readonly t: KnowledgeTranslate
  readonly skill: MemoryExplorerProceduralSkill
  readonly scopeNames: Readonly<Record<string, string>> | undefined
  readonly onReview: PleaseCheckSectionProps['onReviewProcedure']
}): ReactElement {
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState(false)

  const decide = async (decision: MemoryExplorerReviewProcedureRequest['decision']): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await onReview(skill.procedureId, decision)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={css.checkCard} data-procedure-check={skill.procedureId}>
      <div className={css.checkMain}>
        <strong className={css.checkTitle}>{skill.goalType}</strong>
        <div className={css.checkWasIs}>
          <Tag tone="quiet">{t('memory.page.procedure')}</Tag>
          <span className={css.checkMeta}>
            {`${scopeLabel(t, scopeNames, skill.scopeLayer, skill.scopeId)} · ${t('memory.page.verifiedRuns', {
              support: skill.supportRunsCount,
              failures: skill.counterexamplesCount,
            })}`}
          </span>
          {skill.steps.length > 0 && (
            <Button size="xs" variant="ghost" onClick={() => { setExpanded(v => !v) }}>
              {t('memory.page.steps')} ({skill.steps.length})
            </Button>
          )}
        </div>
        {expanded && (
          <ol className={css.procedureList}>
            {skill.steps.map((step, idx) => <li key={idx}>{step}</li>)}
          </ol>
        )}
      </div>
      <div className={css.checkActions}>
        <Button size="md" variant="primary" disabled={busy} onClick={() => { void decide('approve') }}>
          {t('memory.page.approve')}
        </Button>
        <Button size="md" variant="secondary" disabled={busy} onClick={() => { void decide('reject') }}>
          {t('memory.page.reject')}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void decide('deprecate') }}>
          {t('memory.page.retire')}
        </Button>
      </div>
    </div>
  )
}

function InlineLowConfidenceCard({ t, fact, onVerify, onCorrect, onForget }: {
  readonly t: KnowledgeTranslate
  readonly fact: MemoryExplorerFact
  readonly onVerify: () => void
  readonly onCorrect: (statement: string) => Promise<boolean>
  readonly onForget: () => void
}): ReactElement {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(fact.statement)
  const [saving, setSaving] = useState(false)

  return (
    <div className={css.checkCard} data-low-confidence-fact={fact.id}>
      <div className={css.checkMain}>
        <strong className={css.checkTitle}>{fact.statement}</strong>
        <div className={css.checkWasIs}>
          <span className={css.checkMeta}>
            {[t('memory.summary.lowConfidence'), fact.sourceTitle, shortDate(t, fact.validFrom)]
              .filter(p => p !== undefined && p.length > 0).join(' · ')}
          </span>
        </div>
        {editing && (
          <ReplaceEditor
            t={t}
            value={draft}
            onChange={setDraft}
            label={t('memory.page.correctLabel')}
            rows={2}
            saveLabel={t('memory.page.saveCorrection')}
            saving={saving}
            onCancel={() => { setEditing(false) }}
            onSave={(stmt) => {
              setSaving(true)
              void onCorrect(stmt).then((ok) => {
                setSaving(false)
                if (ok) setEditing(false)
              })
            }}
          />
        )}
      </div>
      <div className={css.checkActions}>
        <Button size="md" variant="primary" onClick={onVerify}>
          {t('memory.summary.verifyBtn')}
        </Button>
        <Button size="md" variant="secondary" onClick={() => { setDraft(fact.statement); setEditing(true) }}>
          {t('memory.page.correct')}
        </Button>
        <Button size="sm" variant="ghost" onClick={onForget}>
          {t('memory.page.forget')}
        </Button>
      </div>
    </div>
  )
}
