/** Reversible-action toast: Undo works for 8 seconds (soft delete / archive tokens from the store). */
import { toast } from '../ds/index.ts'
import { actions } from '../store/index.ts'
import { t } from '../i18n/index.ts'

export function toastUndo(title: string, undoToken: string, body?: string): () => void {
  const dismiss = toast({
    title, tone: 'success', durationMs: 8000, ...(body ? { body } : {}),
    action: { label: t('common.undo'), onClick: () => { const ok = actions.dev.undo(undoToken); toast({ title: ok ? t('shell.toastUndone') : t('shell.undoFailed'), tone: ok ? 'info' : 'warn' }) } },
  })
  return dismiss
}
