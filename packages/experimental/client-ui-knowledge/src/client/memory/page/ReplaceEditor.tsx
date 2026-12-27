/**
 * Inline memory editors: `ReplaceEditor` for single-fact corrections, `ConflictReplacement` for
 * governance conflicts, and `TellChangeComposer` for 'Tell Orsus what to change' on Summary.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactElement, RefObject } from 'react'
import { ErrorBar, Button, Checkbox, Input, QuietArea, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  MemoryExplorerCreateRequest,
  MemoryExplorerFact,
  MemoryExplorerGovernanceItem,
  MemoryExplorerKind,
} from '../../../types.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon } from '../design/icons.tsx'
import { Glyph } from './glyph.tsx'
import css from './MemoryPage.module.css'

/** Props of {@link ReplaceEditor}. */
export interface ReplaceEditorProps {
  readonly t: KnowledgeTranslate
  readonly value: string
  readonly onChange: (value: string) => void
  readonly label: string
  readonly rows: number
  readonly saveLabel: string
  readonly onCancel: () => void
  /** Receives the trimmed text; saving is disabled while it is empty. */
  readonly onSave: (statement: string) => void
  /** Why the last save failed; the typed text stays in the box. */
  readonly error?: string | undefined
  /** A save is running, so another one is refused. */
  readonly saving?: boolean | undefined
}

/**
 * Render the replacement editor.
 * @param props - translator, draft, labels and the cancel and save commands.
 * @returns the editor.
 */
export function ReplaceEditor(props: ReplaceEditorProps): ReactElement {
  const { t, value, onChange, label, rows, saveLabel, onCancel, onSave, error, saving = false } = props
  return (
    <div className={css.editBox}>
      <QuietArea value={value} onChange={onChange} label={label} rows={rows} />
      {error !== undefined && <ErrorBar>{error}</ErrorBar>}
      <div className={css.end}>
        <Button size="xs" variant="ghost" onClick={onCancel}>{t('memory.page.cancel')}</Button>
        <Button
          size="xs"
          variant="primary"
          icon={<Glyph name="check" size={14} />}
          disabled={value.trim() === '' || saving}
          onClick={() => { onSave(value.trim()) }}
        >
          {saveLabel}
        </Button>
      </div>
    </div>
  )
}

/** Props of {@link ConflictReplacement}. */
export interface ConflictReplacementProps {
  readonly t: KnowledgeTranslate
  readonly item: Pick<MemoryExplorerGovernanceItem, 'candidateStatement' | 'existingStatement'>
  readonly open: boolean
  readonly onClose: () => void
  readonly onSave: (statement: string, stillOpen: () => boolean) => Promise<string | undefined>
}

/**
 * Render the replacement editor of a conflict.
 * @param props - translator, conflict, visibility and the close and save commands.
 * @returns the editor, or nothing while closed.
 */
export function ConflictReplacement({ t, item, open, onClose, onSave }: ConflictReplacementProps): ReactElement | null {
  const [draft, setDraft] = useState(item.candidateStatement ?? item.existingStatement ?? '')
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const opening = useRef(0)
  useEffect(() => () => { opening.current += 1 }, [])
  if (!open) return null
  return (
    <ReplaceEditor
      t={t}
      value={draft}
      onChange={setDraft}
      label={t('memory.page.editReplacement')}
      rows={2}
      saveLabel={t('memory.page.saveReplacement')}
      error={error}
      saving={saving}
      onCancel={() => {
        opening.current += 1
        setError(undefined)
        onClose()
      }}
      onSave={(statement) => {
        setError(undefined)
        setSaving(true)
        const mine = opening.current
        const stillOpen = (): boolean => opening.current === mine
        void onSave(statement, stillOpen).then((failure) => {
          setSaving(false)
          if (!stillOpen()) return
          if (failure === undefined) onClose()
          else setError(failure)
        })
      }}
    />
  )
}

/** Props for {@link TellChangeComposer}. */
export interface TellChangeComposerProps {
  readonly t: KnowledgeTranslate
  readonly facts: readonly MemoryExplorerFact[]
  readonly inputRef?: RefObject<HTMLInputElement> | undefined
  readonly selectedTargetId?: string | null | undefined
  readonly onSelectTarget?: ((factId: string | null) => void) | undefined
  readonly onCreate: (req: MemoryExplorerCreateRequest, pauseAfter: boolean) => Promise<boolean>
  readonly onCorrect: (factId: string, statement: string, tags: readonly string[]) => Promise<boolean>
}

const clip = (statement: string, max: number): string =>
  statement.length > max ? `${statement.slice(0, max - 1)}…` : statement

/** Chinese and Japanese text has no spaces between words, so a name in it matches anywhere. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
const WORD = String.raw`(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{M}\p{N}_]`

function mentions(text: string, name: string): boolean {
  if (UNSPACED.test(name)) return text.includes(name)
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
  return new RegExp(`(?<!${WORD})${literal}(?!${WORD})`, 'u').test(text)
}

function findMatchingFact(draft: string, facts: readonly MemoryExplorerFact[]): MemoryExplorerFact | undefined {
  const clean = draft.trim().toLowerCase()
  if (clean.length < 6) return undefined
  for (const fact of facts) {
    const ent = fact.entity?.trim().toLowerCase()
    if (ent !== undefined && ent.length >= 3 && mentions(clean, ent)) return fact
    for (const item of fact.entities) {
      const k = item.trim().toLowerCase()
      if (k.length >= 4 && mentions(clean, k)) return fact
    }
  }
  return undefined
}

/**
 * Render the 'Tell Orsus what to change' inline composer on Summary that creates a new memory
 * (with private/personal and pause options) or replaces an existing memory through existing actions.
 * @param props - translator, current facts, and create/correct handlers.
 * @returns The inline composer, hidden when there are no facts and no edit in progress.
 */
export function TellChangeComposer({
  t,
  facts,
  inputRef,
  selectedTargetId,
  onSelectTarget,
  onCreate,
  onCorrect,
}: TellChangeComposerProps): ReactElement | null {
  const [text, setText] = useState('')
  const [manualTarget, setManualTarget] = useState<string>('new')
  const [kind, setKind] = useState<MemoryExplorerKind>('fact')
  const [isPrivate, setIsPrivate] = useState(false)
  const [startPaused, setStartPaused] = useState(false)
  const [focused, setFocused] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (selectedTargetId !== undefined && selectedTargetId !== null) {
      setManualTarget(selectedTargetId)
      const target = facts.find(f => f.id === selectedTargetId)
      if (target !== undefined && text.trim() === '') setText(target.statement)
      setFocused(true)
    }
  }, [selectedTargetId, facts, text])

  // A match is only offered: nothing is replaced until the person chooses it.
  const suggested = useMemo(() => findMatchingFact(text, facts), [text, facts])
  const effectiveTarget = manualTarget === 'new' ? undefined : facts.find(f => f.id === manualTarget)
  const chooseTarget = (id: string): void => {
    setManualTarget(id)
    onSelectTarget?.(id === 'new' ? null : id)
  }

  const expanded = focused || text.trim().length > 0 || (selectedTargetId !== undefined && selectedTargetId !== null)

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmed = text.trim()
    if (trimmed.length === 0 || saving) return
    setSaving(true)
    try {
      const ok = effectiveTarget !== undefined
        ? await onCorrect(effectiveTarget.id, trimmed, effectiveTarget.tags ?? [])
        : await onCreate({
          statement: trimmed,
          layer: isPrivate ? 'global' : 'space',
          kind,
          entities: [],
        }, startPaused)
      if (ok) {
        setText('')
        setManualTarget('new')
        setStartPaused(false)
        setFocused(false)
        onSelectTarget?.(null)
      }
    } finally {
      setSaving(false)
    }
  }

  const targetOptions = useMemo(() => [
    { id: 'new', label: t('memory.summary.changeTargetNone') },
    ...facts.filter((f, index) => index < 25 || f === effectiveTarget).map(f => ({
      id: f.id,
      label: clip(f.statement, 52),
    })),
  ], [facts, effectiveTarget, t])

  if (facts.length === 0 && !expanded && !saving) return null
  const pickerValue = effectiveTarget?.id ?? 'new'

  return (
    <form className={css.changeBox} data-tell-change-composer="" onSubmit={(e) => { void submit(e) }}>
      <div className={css.changeInputRow}>
        <span className={css.changeIcon}><MemoryIcon name="pencil-line" size={15} /></span>
        <Input
          ref={inputRef}
          className={css.changeInput}
          value={text}
          aria-label={t('memory.summary.tellChange')}
          placeholder={t('memory.summary.changePlaceholder')}
          onFocus={() => { setFocused(true) }}
          onChange={(e) => { setText(e.target.value) }}
        />
        <Button
          size="sm"
          variant="primary"
          type="submit"
          loading={saving}
          disabled={text.trim().length === 0 || saving}
        >
          {effectiveTarget !== undefined ? t('memory.summary.changeCorrect') : t('memory.summary.changeSaveNew')}
        </Button>
      </div>

      {expanded && (
        <div className={css.changeOptions}>
          <kit.SelectMenu
            size="sm"
            ariaLabel={t('memory.summary.changePickTarget')}
            value={pickerValue}
            width={280}
            matchWidth={false}
            options={targetOptions}
            onChange={chooseTarget}
          />
          {effectiveTarget === undefined ? (
            <>
              {suggested !== undefined && (
                <Button size="xs" variant="ghost" onClick={() => { chooseTarget(suggested.id) }}>
                  {t('memory.summary.changeSuggest', { statement: clip(suggested.statement, 56) })}
                </Button>
              )}
              <kit.SelectMenu
                size="sm"
                ariaLabel={t('memory.create.kind')}
                value={kind}
                options={[
                  { id: 'fact', label: t('memory.kind.fact') },
                  { id: 'preference', label: t('memory.kind.preference') },
                  { id: 'procedure', label: t('memory.kind.procedure') },
                ]}
                onChange={setKind}
              />
              <Checkbox checked={isPrivate} onChange={setIsPrivate} label={t('memory.summary.privateToggle')} />
              <Checkbox checked={startPaused} onChange={setStartPaused} label={t('memory.summary.pauseToggle')} />
            </>
          ) : (
            <span className={css.caption}>
              {t('memory.summary.changeTargetMatch', { statement: clip(effectiveTarget.statement, 56) })}
            </span>
          )}
          {text.trim().length > 0 && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setText('')
                setManualTarget('new')
                setFocused(false)
                onSelectTarget?.(null)
              }}
            >
              {t('memory.page.cancel')}
            </Button>
          )}
        </div>
      )}
    </form>
  )
}
