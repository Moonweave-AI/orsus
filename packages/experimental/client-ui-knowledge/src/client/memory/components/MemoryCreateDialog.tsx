/** Modal form for adding a new layered memory record with optional tags, pin protection, and relation triple. */

import { useState } from 'react'
import type { FormEvent, ReactElement } from 'react'
import { Modal } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerCreateRequest, MemoryExplorerKind, MemoryExplorerLayer } from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemoryCreateDialog}. */
export interface MemoryCreateDialogProps {
  readonly t: KnowledgeTranslate
  readonly open: boolean
  readonly onClose: () => void
  readonly onSubmit: (request: MemoryExplorerCreateRequest) => Promise<boolean>
}

const WRITE_LAYERS: readonly { readonly layer: MemoryExplorerLayer; readonly key: KnowledgeKey }[] = [
  { layer: 'space', key: 'memory.layer.space' },
  { layer: 'global', key: 'memory.layer.global' },
  { layer: 'project', key: 'memory.layer.project' },
  { layer: 'agent', key: 'memory.layer.agent' },
  { layer: 'session', key: 'memory.layer.session' },
]

const WRITE_KINDS: readonly { readonly kind: MemoryExplorerKind; readonly key: KnowledgeKey }[] = [
  { kind: 'fact', key: 'memory.kind.fact' },
  { kind: 'preference', key: 'memory.kind.preference' },
  { kind: 'procedure', key: 'memory.kind.procedure' },
  { kind: 'episode', key: 'memory.kind.episode' },
]

function splitList(raw: string): readonly string[] {
  return raw.split(',').map(part => part.trim()).filter(part => part.length > 0)
}

/**
 * Render the Create Memory modal dialog.
 * @param props - visibility, translator, and async submit handler.
 * @returns modal dialog element.
 */
export function MemoryCreateDialog({ t, open, onClose, onSubmit }: MemoryCreateDialogProps): ReactElement {
  const [statement, setStatement] = useState('')
  const [layer, setLayer] = useState<MemoryExplorerLayer>('space')
  const [kind, setKind] = useState<MemoryExplorerKind>('fact')
  const [entitiesRaw, setEntitiesRaw] = useState('')
  const [tagsRaw, setTagsRaw] = useState('')
  const [pinned, setPinned] = useState(false)
  const [showRelation, setShowRelation] = useState(false)
  const [relSource, setRelSource] = useState('')
  const [relName, setRelName] = useState('')
  const [relTarget, setRelTarget] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (statement.trim().length === 0 || submitting) return
    setSubmitting(true)
    try {
      const entities = splitList(entitiesRaw)
      const tags = splitList(tagsRaw)
      const hasRel = relSource.trim().length > 0 && relName.trim().length > 0 && relTarget.trim().length > 0
      const ok = await onSubmit({
        statement: statement.trim(),
        layer,
        kind,
        entities,
        ...(tags.length > 0 ? { tags } : {}),
        ...(pinned ? { pinned: true } : {}),
        ...(hasRel
          ? {
            relationSource: relSource.trim(),
            relationName: relName.trim(),
            relationTarget: relTarget.trim(),
          }
          : {}),
      })
      if (ok) {
        setStatement('')
        setEntitiesRaw('')
        setTagsRaw('')
        setPinned(false)
        setRelSource('')
        setRelName('')
        setRelTarget('')
        onClose()
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('memory.create.title')}
      closeLabel={t('memory.detail.close')}
      style={{ maxWidth: 500, width: '100%' }}
    >
      <form className={css.dialogForm} onSubmit={(e) => { void handleSubmit(e) }}>
        <div className={css.formField}>
          <label className={css.formLabel} htmlFor="mem-create-stmt">{t('memory.create.statement')}</label>
          <textarea
            id="mem-create-stmt"
            data-modal-autofocus=""
            rows={3}
            className={css.inspEditInput}
            value={statement}
            placeholder={t('memory.create.statementPlaceholder')}
            onChange={(e) => { setStatement(e.target.value) }}
          />
        </div>

        <div className={css.formRow2}>
          <div className={css.formField}>
            <label className={css.formLabel} htmlFor="mem-create-layer">{t('memory.create.layer')}</label>
            <select
              id="mem-create-layer"
              className={css.nativeSelect}
              value={layer}
              onChange={(e) => {
                const value = e.target.value
                if (value === 'session' || value === 'agent' || value === 'project' || value === 'space' || value === 'global') {
                  setLayer(value)
                }
              }}
            >
              {WRITE_LAYERS.map(item => (
                <option key={item.layer} value={item.layer}>{t(item.key)}</option>
              ))}
            </select>
          </div>
          <div className={css.formField}>
            <label className={css.formLabel} htmlFor="mem-create-kind">{t('memory.create.kind')}</label>
            <select
              id="mem-create-kind"
              className={css.nativeSelect}
              value={kind}
              onChange={(e) => {
                const value = e.target.value
                if (value === 'fact' || value === 'episode' || value === 'procedure' || value === 'preference') {
                  setKind(value)
                }
              }}
            >
              {WRITE_KINDS.map(item => (
                <option key={item.kind} value={item.kind}>{t(item.key)}</option>
              ))}
            </select>
          </div>
        </div>

        <div className={css.formField}>
          <label className={css.formLabel} htmlFor="mem-create-entities">{t('memory.create.entities')}</label>
          <input
            id="mem-create-entities"
            type="text"
            className={css.inspEditInput}
            value={entitiesRaw}
            placeholder={t('memory.create.entitiesPlaceholder')}
            onChange={(e) => { setEntitiesRaw(e.target.value) }}
          />
        </div>

        <div className={css.formField}>
          <label className={css.formLabel} htmlFor="mem-create-tags">{t('memory.create.tags')}</label>
          <input
            id="mem-create-tags"
            type="text"
            className={css.inspEditInput}
            value={tagsRaw}
            placeholder={t('memory.create.tagsPlaceholder')}
            onChange={(e) => { setTagsRaw(e.target.value) }}
          />
        </div>

        <label className={css.filterCheckRow}>
          <input type="checkbox" checked={pinned} onChange={(e) => { setPinned(e.target.checked) }} />
          <span>{t('memory.create.pin')}</span>
        </label>

        <div>
          <button type="button" className={css.popoverLinkBtn} onClick={() => { setShowRelation(v => !v) }}>
            {t('memory.create.advanced')}
          </button>
          {showRelation && (
            <div className={css.formRow3} style={{ marginTop: 8 }}>
              <input
                type="text"
                className={css.inspEditInput}
                value={relSource}
                placeholder={t('memory.create.relationSource')}
                aria-label={t('memory.create.relationSource')}
                onChange={(e) => { setRelSource(e.target.value) }}
              />
              <input
                type="text"
                className={css.inspEditInput}
                value={relName}
                placeholder={t('memory.create.relationName')}
                aria-label={t('memory.create.relationName')}
                onChange={(e) => { setRelName(e.target.value) }}
              />
              <input
                type="text"
                className={css.inspEditInput}
                value={relTarget}
                placeholder={t('memory.create.relationTarget')}
                aria-label={t('memory.create.relationTarget')}
                onChange={(e) => { setRelTarget(e.target.value) }}
              />
            </div>
          )}
        </div>

        <div className={css.actionRow} style={{ justifyContent: 'flex-end' }}>
          <button type="button" className={css.actionBtn} onClick={onClose}>
            {t('memory.fact.cancel')}
          </button>
          <button
            type="submit"
            disabled={submitting || statement.trim().length === 0}
            className={`${css.actionBtn} ${css.actionBtnAccent}`}
          >
            {t('memory.create.submit')}
          </button>
        </div>
      </form>
    </Modal>
  )
}
