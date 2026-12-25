/**
 * The feedback dialog and its acknowledgement and failure toasts, rendered as one entry
 * of `conversation.input.overlay` so each Session owns exactly one of each.
 * The Modal and the Toast both portal to `document.body`; the overlay slot
 * only supplies the per-session controller and the composer card the toast
 * centers over.
 * @module @moonweaveai/orsus-client-ui-message-feedback/client/FeedbackDialog
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  Button, IconWarningOutlineRegular, Modal, Toast,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { FeedbackCategory } from '@moonweaveai/orsus-command-feedback/types'
import type { FeedbackDialogInjected, FeedbackDialogProps, FeedbackOverlayProps } from './slots.ts'
import css from './FeedbackDialog.module.css'

/**
 * The chips in presentation order. A client bundle may not import a Host
 * package's values, so the taxonomy is restated as a complete record of the
 * `FeedbackCategory` union: a missing or foreign id is a compile error.
 */
const CATEGORY_CHIPS = {
  'task-result': true,
  'instruction-following': true,
  'product-interaction': true,
  'service-stability': true,
  'resource-cost': true,
  'security-privacy-permission': true,
  'other': true,
} satisfies Record<FeedbackCategory, true>
const CATEGORIES = Object.keys(CATEGORY_CHIPS) as FeedbackCategory[]

/** Failure codes with their own copy; every other code reads the generic line. */
const FAILURE_COPY: Partial<Record<string, 'error.conflict' | 'error.noteTooLarge'>> = {
  'version-conflict': 'error.conflict',
  'note-too-large': 'error.noteTooLarge',
}

/**
 * Render one Session's feedback dialog and toast.
 * @param props - the dialog hook, the draft verbs, and the locale seat.
 * @returns the modal while a target is open and either toast while it is showing.
 */
export function FeedbackDialog({
  useDialog, edit, submit, dismiss, dismissFailure, dismissToast, onConversationMount, t,
}: FeedbackDialogProps) {
  useEffect(() => {
    onConversationMount?.(true)
    return () => { onConversationMount?.(false) }
  }, [onConversationMount])
  const state = useDialog(s => s)
  // The toast centers over the composer card this entry renders inside of.
  const probeRef = useRef<HTMLSpanElement>(null)
  const [card, setCard] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setCard(probeRef.current?.closest<HTMLElement>('[data-composer-card]') ?? null)
  }, [])
  const toast = state.toast
  const onToastDone = useCallback(() => { dismissToast(toast) }, [dismissToast, toast])
  // A toast retires with the entry that showed it: the Toast's own timer dies
  // on unmount, and the Session's controller must not replay it on return.
  useEffect(() => () => { dismissToast(toast) }, [dismissToast, toast])
  const failureCode = state.failure
  const failure = failureCode === null ? null : t(FAILURE_COPY[failureCode] ?? 'error.generic')
  const onFailureDone = useCallback(() => { dismissFailure() }, [dismissFailure])

  return (
    <>
      <span ref={probeRef} hidden />
      {toast > 0 && failure === null && (
        <Toast
          key={toast}
          text={t('toast.recorded')}
          tone="success"
          anchor={card}
          onDone={onToastDone}
        />
      )}
      {failure !== null && (
        <Toast
          key={`failure-${failureCode}`}
          text={failure}
          icon={<IconWarningOutlineRegular />}
          anchor={card}
          holdMs={6000}
          onDone={onFailureDone}
        />
      )}
      <Modal
        open={state.target !== null}
        title={t('dialog.title')}
        closeLabel={t('close')}
        onClose={dismiss}
        className={css.dialog as string}
        footer={(
          <Button
            size="md"
            variant="primary"
            disabled={state.submitting}
            onClick={() => { void submit() }}
          >
            {state.submitting ? t('submitting') : t('submit')}
          </Button>
        )}
      >
        <div className={css.categories} role="group" aria-label={t('dialog.categories')}>
          {CATEGORIES.map(category => (
            <Button variant="secondary" size="sm"
              key={category}
              className={state.category === category ? `${css.chip} ${css.chipActive}` : css.chip}
              aria-pressed={state.category === category}
              disabled={state.submitting}
              onClick={() => { edit({ category: state.category === category ? null : category }) }}
            >
              {t(`category.${category}`)}
            </Button>
          ))}
        </div>
        <textarea
          className={css.detail}
          aria-label={t('dialog.detail')}
          placeholder={t('dialog.hint')}
          value={state.text}
          readOnly={state.submitting}
          onChange={(event) => { edit({ text: event.target.value }) }}
        />
      </Modal>
    </>
  )
}

function FeedbackOverlaySession({ face, t }: {
  readonly face: FeedbackDialogInjected
  readonly t: FeedbackOverlayProps['t']
}) {
  const dialogStore = face.hooks.dialog
  const useDialog = useCallback(
    <T,>(selector: (state: ReturnType<typeof dialogStore.getSnapshot>) => T): T =>
      useSyncExternalStore(
        listener => dialogStore.subscribe(listener),
        () => selector(dialogStore.getSnapshot()),
      ),
    [dialogStore],
  )
  const active = useDialog(state => state.target !== null || state.toast > 0 || state.failure !== null)
  if (!active) return null
  return (
    <FeedbackDialog
      useDialog={useDialog}
      edit={face.edit}
      submit={face.submit}
      dismiss={face.dismiss}
      dismissFailure={face.dismissFailure}
      dismissToast={face.dismissToast}
      t={t}
    />
  )
}

/**
 * Root-overlay feedback host so opening Session feedback from the sidebar works
 * immediately even when that Session is not currently viewed in the Conversation.
 * @param props - root overlay runtime, revision hook, unmounted Session lookup, and localized copy.
 * @returns one dialog host per unmounted Session that currently has an open dialog or toast.
 */
export function FeedbackOverlayHost({
  useRevision, unmountedSessions, dialogFaceFor, t,
}: FeedbackOverlayProps) {
  useRevision(value => value)
  const sessions = unmountedSessions()
  return (
    <>
      {sessions.map(sessionId => (
        <FeedbackOverlaySession key={sessionId} face={dialogFaceFor(sessionId)} t={t} />
      ))}
    </>
  )
}
