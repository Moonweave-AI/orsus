/**
 * Clean New Memory Dialog (`MemoryCreateDialog.tsx`).
 * Accessible via More menu or Command Palette without adding noisy top-level CTA chrome.
 */
import { useEffect, useState } from 'react'
import { Dialog, toast } from '../../../ds/index.ts'
import { useT } from '../../../i18n/index.ts'
import { actions } from '../../../store/index.ts'
import { unmapMemoryCategory, type MemoryCategory, type MemoryLayer } from '../state/memoryStore.ts'
import { selectionStore, useSelectionStore } from '../state/selectionStore.ts'
import css from './workspace.module.css'

export function MemoryCreateDialog() {
  const t = useT()
  const open = useSelectionStore((s) => s.createOpen)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [category, setCategory] = useState<MemoryCategory>('knowledge')
  const [layer, setLayer] = useState<MemoryLayer>('space')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) {
      setTitle('')
      setContent('')
      setCategory('knowledge')
      setLayer('space')
      setBusy(false)
    }
  }, [open])

  const close = (): void => { selectionStore.setCreateOpen(false) }

  const submit = async (): Promise<void> => {
    if (!title.trim() || !content.trim() || busy) return
    setBusy(true)
    try {
      const created = await actions.memoryStudio.createMemory({
        title: title.trim(),
        statement: content.trim(),
        kind: unmapMemoryCategory(category),
        layer,
      })
      toast({ title: t('memory.toast.created'), tone: 'success' })
      selectionStore.selectNode(`mem:${created.id}`, true)
      close()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('memory.create.title')}
      size="md"
      footer={
        <div data-memory-workspace="" style={{ display: 'flex', gap: 8 }}>
          <button type="button" className={css.actionBtn} onClick={close}>{t('memory.action.cancel')}</button>
          <button
            type="button"
            className={`${css.actionBtn} ${css.actionBtnAccent}`}
            disabled={!title.trim() || !content.trim() || busy}
            onClick={() => { void submit() }}
          >
            {t('memory.action.create')}
          </button>
        </div>
      }
    >
      <form
        data-memory-workspace=""
        className={css.formStack}
        onSubmit={(e) => { e.preventDefault(); void submit() }}
      >
        <div className={css.fieldCol}>
          <label className={css.fieldTitle} htmlFor="mem-new-title">{t('memory.create.fieldTitle')}</label>
          <input
            id="mem-new-title"
            type="text"
            autoFocus
            className={css.inspEditInput}
            style={{ padding: '7px 10px' }}
            value={title}
            placeholder={t('memory.create.fieldTitlePlaceholder')}
            onChange={(e) => { setTitle(e.target.value) }}
          />
        </div>
        <div className={css.fieldCol}>
          <label className={css.fieldTitle} htmlFor="mem-new-content">{t('memory.create.fieldContent')}</label>
          <textarea
            id="mem-new-content"
            rows={4}
            className={css.inspEditInput}
            value={content}
            placeholder={t('memory.create.fieldContentPlaceholder')}
            onChange={(e) => { setContent(e.target.value) }}
          />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div className={css.fieldCol}>
            <label className={css.fieldTitle} htmlFor="mem-new-type">{t('memory.create.fieldType')}</label>
            <select
              id="mem-new-type"
              className={css.nativeSelect}
              value={category}
              onChange={(e) => { setCategory(e.target.value as MemoryCategory) }}
            >
              <option value="knowledge">{t('memory.kind.knowledge')}</option>
              <option value="preference">{t('memory.kind.preference')}</option>
              <option value="episode">{t('memory.kind.episode')}</option>
              <option value="procedure">{t('memory.kind.procedure')}</option>
            </select>
          </div>
          <div className={css.fieldCol}>
            <label className={css.fieldTitle} htmlFor="mem-new-scope">{t('memory.create.fieldScope')}</label>
            <select
              id="mem-new-scope"
              className={css.nativeSelect}
              value={layer}
              onChange={(e) => { setLayer(e.target.value as MemoryLayer) }}
            >
              <option value="global">{t('memory.layer.personal')}</option>
              <option value="space">{t('memory.layer.space')}</option>
              <option value="project">{t('memory.layer.project')}</option>
              <option value="agent">{t('memory.layer.agent')}</option>
              <option value="session">{t('memory.layer.session')}</option>
            </select>
          </div>
        </div>
      </form>
    </Dialog>
  )
}
