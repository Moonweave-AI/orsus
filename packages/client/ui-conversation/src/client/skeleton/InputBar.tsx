/** The default composer body: the 'conversation.composer.bar' slot entry.
 * Machine state arrives through the standard provide channel
 * (useInput + inputActions); the keyboard/DOM command face and stop arrive
 * through this entry's own inject, whose hooks compartment binds
 * useNotices/useLexicon; layout-phase inputs (variant and placeholder) ride
 * the owner props. Session facts
 * (running/removed/promptError) are self-selected via useSession.
 *
 * The text surface is the shell-owned Lexical editor bound here through
 * ComposerContentEditable; chips render as decorator portals, and the
 * keymap registers submit/menu/paste gestures on the editor command layer.
 * The no-session state renders the SAME div inert as the Workspace-picker
 * trigger instead of a parallel tree.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent, MouseEvent } from 'react'
import clsx from 'clsx'
import {
  Button, IconFolderCloseMedium, IconPlusOutlineRegular, IconStopFillRegular, IconWarningOutlineRegular, Toast,
  Tooltip, isDomElement, IconArrowUpOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
// Type-only: the `plan` projection key merge (the TodoDock posture — the
// composer reads a host-computed value; the domain owns the key).
import type {} from '@moonweaveai/orsus-plan-mode/client'
// Type-only: the `goal` projection key merge (hint disambiguation).
import type {} from '@moonweaveai/orsus-goal/client'
// The `imageLimits` projection key merge (intake pre-check) arrives with the
// wire types: apiproxy's sessions contract declares it, and client-runtime's
// api-remotes import already places it in every client program.
import type { Translate } from '@moonweaveai/orsus-client-ui-slots'
import type { ComposerBarProps, ComposerLocationOwnerProps } from '../contract/slots.ts'
import { ContextMeter } from './ContextMeter.tsx'
import { DraftEditor } from '../input/editor/DraftEditor.tsx'
import {
  focusDraftEditor, installDraftFilePicker, installDraftKeymap, installDraftWheel,
  keepDraftFocus, revealDraftSelection,
} from '../input/editor/view-binding.ts'
import { resolveSubmitMode } from '../input/submission-policy.ts'
import { attachmentErrorText, imageSizeText } from '../image-labels.ts'
import { isImageMediaType } from '../service.ts'
import { observeControlRow } from './control-row-layout.ts'
import { workspaceHoverTitle, workspaceName } from './workspace-display.ts'
import type {} from './workspace-folder.ts'
import css from './InputBar.module.css'

/** Props of the default composer bar. */
export type InputBarProps = ComposerBarProps

/**
 * Render the resident draft editor, composer actions and Session controls.
 * @param props - Session sources, locale, workspace picker, and composer slots.
 * @returns The message card and its configured footer.
 */
export const InputBar = memo(function InputBar({
  useSession, useInput, inputActions, keyboard, addFiles, removeAttachment, resolveDraftAttachments,
  retryFileUpload,
  toggleCommandMenu, stop, t,
  renderSlot, useBusyEnter, useAgentName, useFileUploads, useNotices, useLexicon, useMenuLauncher, useStopShortcut,
  useProjection, useSessions, useWorkspaces, useWorkspaceFolder, useSpaceScope, readProjectGit, contextBudget,
  sessionId, variant, disabled: inert = false, blocked,
  workspacePickerOpen = false, onRequestWorkspace,
  placeholder, accessory, pendingApproval = false,
}: InputBarProps) {
  const folder = useWorkspaceFolder?.(value => value)
  const cwd = useSessions(list => sessionId === undefined ? undefined : list.byId[sessionId]?.cwd)
  const effectiveCwd = folder !== undefined ? folder.path : cwd
  const missingChosenFolder = folder !== undefined && folder.path === undefined
    && (folder.switching === true || folder.location.kind !== 'host')
  // A device that is still connecting does not hold the message back: the Host starts the turn once it is reached.
  const locationPending = folder?.switching === true || missingChosenFolder
  const spaceScope = useSpaceScope(value => value)
  const project = effectiveCwd === undefined || effectiveCwd === ''
    ? undefined
    : workspaceName(effectiveCwd, t('workspace.defaultName'), spaceScope)
  const workspaceId = useWorkspaces((state) => {
    if (folder !== undefined) return folder.phase === 'pending' ? undefined : folder.workspaceId
    return project === undefined || sessionId === undefined
      ? undefined
      : state.items.find(workspace => workspace.path === cwd && workspace.sessionIds.includes(sessionId))?.workspaceId
  })
  const [gitRevision, setGitRevision] = useState(0)
  const refreshProjectGit = useCallback(() => { setGitRevision(revision => revision + 1) }, [])
  const [gitRead, setGitRead] = useState<(Pick<ComposerLocationOwnerProps, 'projectGit' | 'projectGitUnavailable'> & {
    readonly workspaceId: typeof workspaceId
  }) | null>(null)
  useEffect(() => {
    if (workspaceId === undefined || readProjectGit === undefined) return
    const controller = new AbortController()
    const unavailable = () => {
      if (!controller.signal.aborted) setGitRead({ workspaceId, projectGitUnavailable: true })
    }
    void readProjectGit(workspaceId, controller.signal).then((value) => {
      if (controller.signal.aborted) return
      if (value === undefined) unavailable()
      else setGitRead({ workspaceId, projectGit: value })
    }, unavailable)
    return () => { controller.abort() }
  }, [workspaceId, gitRevision, readProjectGit])
  const currentGit = gitRead?.workspaceId === workspaceId ? gitRead : null
  const input = useInput(s => s)
  const notice = useNotices(s => s)
  const busyEnter = useBusyEnter(s => s)
  const stopKeys = useStopShortcut(keys => keys)
  const agent = useAgentName(name => name)
  void useLexicon // hook seat stays bound by the inject compartment; text-ref decoration rides the shell's editor transforms
  const commandMenuOpen = useMenuLauncher(source => source === 'command')
  const [activity, setActivity] = useState(false)
  useEffect(() => { setActivity(false) }, [sessionId])
  const promptError = useSession(s => s.promptError) ?? null
  const running = useSession(s => s.running) ?? false
  const subagent = useSession(s => s.subagent) ?? null
  const removed = useSession(s => s.removed) ?? false
  // Workspace and submission blocks take priority over the projected Plan hint.
  const planActive = useProjection('plan', plan => plan !== undefined && (plan.pending ? !plan.active : plan.active))
  // Absent (undefined: no frame yet) and cleared (null) both mean no goal.
  const hasGoal = useProjection('goal', goal => goal != null)
  // Session-maybe: the machine faces are absent together while no session is
  // current; the bar renders the same DOM inert instead of a parallel tree.
  const live = input !== undefined && keyboard !== undefined && inputActions !== undefined
  const draft = input?.draft ?? ''
  const editor = keyboard?.editor ?? null
  const attachments = useMemo(
    () => input === undefined || resolveDraftAttachments === undefined ? [] : resolveDraftAttachments(input.attachmentIds),
    [resolveDraftAttachments, input?.attachmentIds],
  )
  const empty = draft.trim() === '' && attachments.length === 0
  const uploads = useFileUploads(snapshot => snapshot)
  // Send waits for every picked file: uploading and failed drafts both hold
  // the gate (a failed upload is retried or removed, never silently dropped).
  const uploadsPending = attachments.some(
    attachment => attachment.kind === 'file' && uploads[attachment.id]?.status !== 'ready',
  )
  // Transient error banner (machine notices, image-intake rejections, and
  // prompt failures): the seq keys the Toast so an identical repeated message
  // restarts the hold-then-fade cycle instead of reusing the faded one.
  const [toast, setToast] = useState<{ seq: number; text: string } | null>(null)
  const toastSeq = useRef(0)
  const showToast = useCallback((text: string) => {
    toastSeq.current += 1
    setToast({ seq: toastSeq.current, text })
  }, [])
  const dismissToast = useCallback(() => { setToast(null) }, [])
  // The deployment's image-intake limits (absent while no attachment service
  // is composed — the pre-check below then defers entirely to the host).
  const imageLimits = useProjection('imageLimits')
  // Prompt failures are ordinary failures (no create/attach transaction exists
  // anymore): the toast announces promptError, the draft stays in the machine,
  // and the user resubmits. A remount over a session whose machine still holds
  // an unresolved promptError deliberately re-announces it once — the failure
  // is still pending, and a transient banner is its only surface. Attachment
  // rejections show product copy keyed by the wire reason — whichever domain
  // refused them. Writer contention has localized recovery guidance; other
  // failures retain the diagnostic message and code.
  useEffect(() => {
    if (promptError === null) return
    const { error } = promptError
    if (error.code === 'session/writer-held') {
      showToast(t('error.sessionInUse'))
      return
    }
    showToast(error.code === 'session/attachment-invalid' || error.code === 'subagent/attachment-invalid'
      ? attachmentErrorText(t, error.details.reason, imageLimits)
      : `${error.message} (${error.code})`)
  }, [promptError, showToast, t, imageLimits])
  useEffect(() => {
    if (notice?.level === 'error') showToast(notice.text)
  }, [notice, showToast])
  const rowRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const row = rowRef.current
    if (row === null) return
    return observeControlRow(row)
  }, [])
  const cardRef = useRef<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  // A continuable child without its live parent cannot accept human input,
  // but its independent Stop below stays available while it runs.
  const continuable = subagent?.address.mode === 'continuable'
  const parentOffline = continuable && subagent.parentAvailable !== true
  // Running input stays free; locked = session removed, the
  // inert no-workspace state, the machine faces absent (no session), or a
  // parent-offline continuable child. An owner block also disables input;
  // adjudicating and submitting render read-only so the draft stays visible.
  const disabled = removed || inert || !live || blocked !== undefined || parentOffline
  const locked = disabled
  // The model seat stays live for model-selection blocks (where picking a model
  // clears the block), while read-only blocks (`lockModel`) and non-session
  // disabled states lock it.
  const modelSeatLocked = removed || inert || !live || blocked?.lockModel === true
  const machineBusy = input?.phase === 'adjudicating' || input?.phase === 'submitting'
  // The no-workspace surface remains the resident DOM node but acts as the
  // existing picker trigger. Message controls stay locked until a Session
  // exists; the trigger itself is read-only rather than disabled so pointer
  // and keyboard users can reach the recovery action.
  const workspaceTrigger = inert && !removed && onRequestWorkspace !== undefined
  const editorDisabled = removed || (locked && !workspaceTrigger)
  const editable = live && !locked && !machineBusy
  const steeringAvailable = subagent === null || subagent.address.mode === 'continuable'
  const canSteerQueue = !locked && !machineBusy && !commandMenuOpen && empty && running && steeringAvailable
    && input.queue.length > 0

  useEffect(() => {
    if (input === undefined || inputActions === undefined) return
    if (attachments.length !== input.attachmentIds.length) {
      inputActions.pruneAttachments(attachments.map(attachment => attachment.id))
    }
  }, [attachments, input?.attachmentIds, inputActions])

  // Scroll the draft scrollport the minimum that brings the selection focus
  // into view — the browser's own behavior for typing, performed for the
  // paths where it does not act (programmatic focus with preventScroll, and
  // session switches that land the caret off screen). The live DOM selection
  // is the ruler; no mirror layer exists to consult.
  const revealSelection = (): void => {
    revealDraftSelection(scrollRef)
  }

  // A new conversation starts in the box; an existing one keeps the reader's
  // place in the transcript. Lexical's focus() suppresses the browser's
  // scroll walk (preventScroll inside), so the reveal in our own scrollport
  // is ours to perform — switching to a longer draft otherwise leaves the
  // caret (restored at the draft's end) off screen.
  useEffect(() => {
    if (locked || editor === null) return
    if (variant === 'hero') focusDraftEditor(editor, revealSelection)
    else revealSelection()
  }, [locked, sessionId, editor, variant])

  // A persisted draft arrives AFTER the unlock effect: DefaultConversationViews
  // adopts it in its own mount effect, and a parent's mount effect runs after
  // its children's. Reveal when the draft becomes non-empty so a restored long
  // draft does not stay at its head with the caret at its end. This effect does
  // not focus: send-clear, failed-send restore, and first-character transitions
  // must not steal focus from another control the user moved to.
  useEffect(() => {
    if (locked || draft === '') return
    revealSelection()
  }, [draft !== ''])

  // Wheel chaining on the draft scrollport, one lifetime (it is never
  // unmounted — the inert state renders the same element disabled). While the
  // capped box can still move in this direction, keep the native scroll; only
  // at its own edge forward the delta to the active conversation scrollport, so
  // a short draft never traps the gesture and a long draft stays scrollable.
  // Hero mounts have no host and keep native wheel scrolling.
  useEffect(() => {
    return installDraftWheel(scrollRef)
  }, [])

  // Intake pre-check: an addition that would break a projected image limit is
  // refused as a whole batch, announced immediately, and never enters the
  // rail. Only the image subset is limit-checked: generic files carry no
  // client-side size or count limit and upload as soon as they are picked.
  // The host enforces the same image limits at submit for callers that bypass
  // this composer.
  const intakeFiles = useCallback((files: readonly File[], directories?: ReadonlySet<File>): void => {
    if (locked || machineBusy || (subagent !== null && !continuable) || addFiles === undefined || files.length === 0) return
    const rejected = ((): string | null => {
      // Child prompts support images, but not generic file receipts or the
      // Desktop path-reference fallback. Refuse mixed batches before intake.
      if (continuable && files.some(file => directories?.has(file) || !isImageMediaType(file.type))) {
        return t('image.unsupportedType')
      }
      if (imageLimits !== undefined) {
        const mediaTypes = imageLimits.mediaTypes as readonly string[]
        const images = files.filter(file => mediaTypes.includes(file.type))
        const imageAttachments = attachments.filter(attachment => attachment.kind === 'image')
        if (imageAttachments.length + images.length > imageLimits.maxImagesPerMessage) {
          return t('image.tooMany', { count: imageLimits.maxImagesPerMessage })
        }
        if (images.some(file => file.size > imageLimits.maxImageBytes)) {
          return t('image.fileTooLarge', { size: imageSizeText(imageLimits.maxImageBytes) })
        }
        const total = imageAttachments.reduce((sum, attachment) => sum + attachment.file.size, 0)
          + images.reduce((sum, file) => sum + file.size, 0)
        if (total > imageLimits.maxMessageImageBytes) {
          return t('image.totalTooLarge', { size: imageSizeText(imageLimits.maxMessageImageBytes) })
        }
      }
      return addFiles(files, directories)
    })()
    if (rejected !== null) showToast(rejected)
  }, [locked, machineBusy, subagent, continuable, addFiles, attachments, imageLimits, showToast, t])

  const canAcceptDrop = (subagent === null || continuable) && !locked && !machineBusy && addFiles !== undefined

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const onPickFiles = (e: ChangeEvent<HTMLInputElement>): void => {
    const picked = e.target.files === null ? [] : [...e.target.files]
    // Reset so picking the same file again re-fires the change event.
    e.target.value = ''
    if (picked.length > 0) intakeFiles(picked)
  }

  // The keymap handlers read live bar state through this ref so the editor
  // registration survives re-renders without re-arming per keystroke.
  const gate = useRef({
    locked, machineBusy, canSteerQueue, running, steeringAvailable, busyEnter,
    intakeFiles, uploadsPending, showToast, t, canAcceptDrop,
  })
  gate.current = {
    locked, machineBusy, canSteerQueue, running, steeringAvailable, busyEnter,
    intakeFiles, uploadsPending, showToast, t, canAcceptDrop,
  }

  useEffect(() => {
    if (keyboard === undefined) return
    return installDraftFilePicker(keyboard, gate, fileInputRef)
  }, [keyboard])

  const locationPendingRef = useRef(locationPending)
  locationPendingRef.current = locationPending
  const keymapKeyboard = useMemo<typeof keyboard>(() => keyboard === undefined ? undefined : {
    editor: keyboard.editor,
    get snapshot() { return keyboard.snapshot },
    caretSpan: () => keyboard.caretSpan(),
    arbitrate: (key, composing) => keyboard.arbitrate(key, composing),
    space: () => keyboard.space(),
    dismissPopup: () => { keyboard.dismissPopup() },
    submit: (mode, source) => {
      if (locationPendingRef.current) return
      keyboard.submit(mode, source)
    },
    steerQueue: () => {
      if (locationPendingRef.current) return
      keyboard.steerQueue()
    },
    paste: (text) => { keyboard.paste(text) },
    bindFilePicker: picker => keyboard.bindFilePicker(picker),
  }, [keyboard])

  useEffect(() => {
    if (editor === null || keymapKeyboard === undefined) return
    return installDraftKeymap(editor, keymapKeyboard, gate)
  }, [editor, keymapKeyboard])

  // Button presses steal focus from the editor; suppress at mousedown so
  // typing continues seamlessly. Lexical's focus() carries preventScroll and
  // restores the previous selection, so no reveal is needed: the caret has
  // not moved, and the next keystroke gets the browser's native one.
  const keepFocus = (e: MouseEvent<HTMLButtonElement>): void => {
    keepDraftFocus(e, editor)
  }

  const onCardMouseDown = (e: MouseEvent<HTMLDivElement>): void => {
    if (!editable || editor === null || e.button !== 0 || e.defaultPrevented) return
    const target = e.target
    if (!isDomElement(target) || !e.currentTarget.contains(target)) return
    if (target.closest('[data-composer-overlay]') !== null) return
    if (scrollRef.current?.contains(target)) return
    const control = target.closest('button, a, input, select, textarea, [role="button"], [contenteditable], [tabindex]')
    if (control !== null && e.currentTarget.contains(control)) return
    e.preventDefault()
    // Lexical's stored selection can lag behind native caret moves, so calling
    // editor.focus() on a focused editor can restore an older caret.
    if (e.currentTarget.ownerDocument.activeElement !== editor.getRootElement()) focusDraftEditor(editor, revealSelection)
  }

  const onToggleCommandMenu = (): void => {
    if (keyboard === undefined) return
    // The menu is a combobox over the editor, so the keyboard has to be there
    // before the launcher opens it: activating the button from the keyboard
    // leaves focus on the button, and restoring it afterwards would re-track an
    // empty draft and close the menu again.
    if (editor !== null) focusDraftEditor(editor, revealSelection)
    toggleCommandMenu?.(keyboard.caretSpan())
  }

  // The no-session Workspace trigger: the resident editable div acts as the
  // picker trigger for keyboard users (no editor is bound in this state).
  const onWorkspaceKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (!workspaceTrigger) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onRequestWorkspace()
    }
  }

  // An ordinary running session keeps Stop while the composer is empty or
  // owner-blocked; an actionable draft gets the busy Send action, delivered
  // through the same mode plain Enter resolves to. The label names that mode
  // only when the click would deliver a plain message right now — an enabled
  // button (no pending upload) over a non-empty draft that is neither a
  // claimed command nor a `/` line headed for adjudication — so it never
  // describes a delivery the click cannot or does not perform; every other
  // state keeps plain Send. A continuable child keeps Send primary and
  // exposes Stop independently.
  const primaryStops = (running || pendingApproval) && subagent === null && (empty || blocked !== undefined)
  const halt = blocked?.lockStop === true ? undefined : stop
  const lockedStop = blocked?.lockStop === true ? blocked.reason : undefined
  // Disabled native buttons may omit mouseleave; their tooltip must close from state.
  const primaryDisabled = primaryStops ? halt === undefined : empty || disabled || machineBusy || uploadsPending || locationPending
  const interruptible = running && continuable
  const primarySubmitMode = resolveSubmitMode(busyEnter, running, 'enter', steeringAvailable)
  const plainMessageDraft = !empty && input?.phase === 'plain' && !draft.trimStart().startsWith('/')
  const primaryLabel = primaryStops
    ? t('input.stop')
    : running && steeringAvailable && !disabled && !uploadsPending && !locationPending && plainMessageDraft
      ? t(primarySubmitMode === 'steer' ? 'input.send.steer' : 'input.send.queue')
      : t('input.send')
  const onPrimary = (): void => {
    if (primaryStops) {
      halt?.()
      return
    }
    if (keyboard === undefined) return // absent machine: the button is disabled
    /* v8 ignore next -- defensive: the primary button is disabled for empty, disabled, and pending-upload states. */
    if (!empty && !disabled && !machineBusy && !uploadsPending && !locationPending) keyboard.submit(primarySubmitMode, 'click')
  }

  // Claim ghost hint: rendered by CSS as generated content after the last
  // paragraph while the claim's args are blank (a hint implies a single-line
  // token draft). The translated per-command hint wins over the claim's own.
  const claimActive = (input?.phase === 'claimed' || input?.phase === 'submitting')
    && input.claim !== undefined && draft.startsWith(input.claim.token)
  const rawHint = claimActive && input.claim.hint !== undefined
    && draft.slice(input.claim.token.length).trim() === ''
    ? input.claim.hint
    : null
  const hint = ((): string | null => {
    if (rawHint === null) return null
    const commandName = input?.claim?.name ?? ''
    const hintKey = `hint.${commandName === 'goal' && hasGoal ? 'goal.active' : commandName}`
    // Dynamic lookup by claimed command name: unknown commands miss the
    // dictionary and keep the machine's own hint, so the call is wide.
    const translated = (t as Translate)(hintKey)
    return translated !== hintKey ? translated : rawHint
  })()

  const placeholderText = placeholder ?? (parentOffline
    ? t('placeholder.parentOffline')
    : disabled
      ? t('placeholder.unavailable')
      // The steer hint deliberately outranks the plan placeholder:
      // while it shows, the whole-queue gesture is genuinely available
      // (the gate never consults plan mode), so the actionable hint wins.
      : canSteerQueue
        ? t('placeholder.steerQueue')
        : pendingApproval && subagent === null
          ? t('placeholder.approvalPending')
          : planActive ? t('placeholder.plan')
            : variant === 'hero' ? t('placeholder.hero') : agent === undefined ? t('placeholder.defaultUnnamed') : t('placeholder.default', { agent }))

  return (
    <div className={css.root}>
      {toast !== null && (
        <Toast
          key={toast.seq}
          text={toast.text}
          icon={<IconWarningOutlineRegular />}
          anchor={cardRef.current}
          onDone={dismissToast}
        />
      )}
      {notice?.level === 'info' && (
        <div className={css.notice} role="status">
          {notice.text}
        </div>
      )}
      {/* Trigger clicks land on the card, not the editor: the toolbar row's
          disabled controls swallow clicks otherwise (the CSS state disarms
          their pointer events), so the WHOLE capsule is the pick target.
          pointerdown stops here so the Menu's outside-close cannot race the
          click's reopen (close-then-open flickers the chip's open echo). */}
      <div
        ref={cardRef}
        className={clsx(css.card, workspaceTrigger && css.cardWorkspaceTrigger)}
        data-composer-card
        onClick={workspaceTrigger ? onRequestWorkspace : undefined}
        onPointerDown={workspaceTrigger ? (e) => { e.stopPropagation() } : undefined}
        onMouseDown={onCardMouseDown}
      >
        {sessionId !== undefined && (
          <div className={css.overlayAnchor} data-composer-overlay>{renderSlot('conversation.input.overlay', {})}</div>
        )}
        {accessory !== undefined && <div className={css.accessory}>{accessory}</div>}
        {renderSlot('conversation.input.attachments', {
          attachments,
          canAcceptDrop,
          onAddFiles: intakeFiles,
          onRemoveAttachment: (id) => { removeAttachment?.(id) },
          uploads,
          onRetryFile: (id) => { retryFileUpload?.(id) },
          dropLimits: imageLimits === undefined ? undefined : {
            count: imageLimits.maxImagesPerMessage,
            size: imageSizeText(imageLimits.maxImageBytes),
          },
        })}
        <div className={css.row}>
          <div className={css.tools} hidden={activity}>
            <Tooltip label={t('input.commands')} side="top" delayMs={500}>
              <Button
                variant="ghost"
                size="sm"
                className={css.add}
                aria-label={t('input.commands')}
                aria-haspopup="listbox"
                aria-expanded={commandMenuOpen}
                disabled={locked || toggleCommandMenu === undefined}
                onMouseDown={keepFocus}
                onClick={onToggleCommandMenu}
              >
                <IconPlusOutlineRegular size={20} />
              </Button>
            </Tooltip>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              disabled={subagent !== null}
              hidden
              onChange={onPickFiles}
            />
          </div>
          {/* One scrollport, one text surface: the contenteditable grows with
              its content and .scroll — height-capped in CSS — is the only
              thing that scrolls. Chips are decorator portals inside the same
              surface, so wrapping, caret geometry, and scrolling are the
              browser's own. */}
          <DraftEditor
            classNames={css}
            editor={editor}
            scrollRef={scrollRef}
            editable={editable}
            editorDisabled={editorDisabled}
            phase={input?.phase ?? 'inert'}
            placeholderText={placeholderText}
            // A lock or workspace reason stays whole; only the ordinary prompts shorten.
            compactPlaceholderText={placeholder !== undefined || parentOffline || disabled || workspaceTrigger ? undefined : t('placeholder.compact')}
            // A Session composer is named for its agent whatever the placeholder says about its state.
            ariaLabel={workspaceTrigger ? t('hero.chooseWorkspace')
              : variant === 'hero' || agent === undefined ? placeholderText : t('input.label', { agent })}
            workspaceTrigger={workspaceTrigger}
            workspacePickerOpen={workspacePickerOpen}
            onWorkspaceKeyDown={onWorkspaceKeyDown}
            hint={hint}
            showPlaceholder={draft === '' && attachments.length === 0 && !claimActive}
          />
          <div className={clsx(css.trailing, activity && css.trailingActive)}>
            <div className={css.standardControls} hidden={activity}>
              {sessionId !== undefined && (
                <div className={css.modes}>
                  {renderSlot('conversation.input.plan', { locked })}
                </div>
              )}
              {input === undefined || sessionId === undefined
                ? null
                : renderSlot('conversation.input.left', {})}
              {input === undefined || sessionId === undefined
                ? null
                : renderSlot('conversation.input.right', {})}
            </div>
            {input === undefined || sessionId === undefined ? null : <div className={activity ? css.activityExpanded : css.activity}>
              {renderSlot('conversation.input.activity', { locked, onActiveChange: setActivity })}
            </div>}
            {interruptible && (
              <Tooltip label={t('input.stop')} shortcutKeys={stopKeys} side="top" delayMs={500} disabled={halt === undefined}>
                <Button
                  variant="secondary"
                  className={css.primary}
                  aria-label={t('input.stop')}
                  disabled={halt === undefined}
                  title={lockedStop}
                  data-stop-locked={lockedStop === undefined ? undefined : ''}
                  onMouseDown={keepFocus}
                  onClick={halt}
                >
                  <IconStopFillRegular size={16} />
                </Button>
              </Tooltip>
            )}
            <Tooltip label={primaryStops ? t('input.stop') : primaryLabel} shortcutKeys={primaryStops ? stopKeys : undefined} side="top" delayMs={500} disabled={primaryDisabled}>
              <Button
                variant="primary"
                className={css.primary}
                aria-label={primaryLabel}
                disabled={primaryDisabled}
                title={primaryStops ? lockedStop : undefined}
                data-stop-locked={primaryStops && lockedStop !== undefined ? '' : undefined}
                onMouseDown={keepFocus}
                onClick={onPrimary}
              >
                {primaryStops ? (
                  <IconStopFillRegular size={12} />
                ) : (
                  <IconArrowUpOutlineRegular size={16} />
                )}
              </Button>
            </Tooltip>
          </div>
        </div>
      </div>
      {/* The status line is part of the Composer in every state, so the card never changes its place. */}
      <div ref={rowRef} className={css.statusline} data-statusline="" data-composer-footer="">
        <div className={css.location}>
          {sessionId === undefined ? null : renderSlot('conversation.composer.location', {
            projectGit: currentGit?.projectGit,
            projectGitUnavailable: currentGit?.projectGitUnavailable,
            refreshProjectGit: workspaceId === undefined ? undefined : refreshProjectGit,
          })}
          {sessionId !== undefined ? (
            (() => {
              const projectName = missingChosenFolder
                ? t('open.folderAction')
                : (project ?? t('hero.noWorkspace'))
              const projectTitle = missingChosenFolder
                ? t('open.folderComposer')
                : (effectiveCwd !== undefined && project !== undefined
                  ? workspaceHoverTitle(effectiveCwd, project)
                  : t('hero.chooseWorkspace'))
              const owner = {
                name: projectName, title: projectTitle, className: css.project, labelClassName: css.projectLabel,
              }
              const plain = (
                <span className={owner.className} title={owner.title}>
                  <IconFolderCloseMedium size={16} />
                  <span className={owner.labelClassName}>{projectName}</span>
                </span>
              )
              return (
                <span className={css.seat} data-session-seat="project" data-session-workspace="" title={projectTitle}>
                  {renderSlot('conversation.composer.project', owner, { fallback: plain })}
                </span>
              )
            })()
          ) : null}
        </div>
        <div className={css.dock} data-composer-dock>
          {variant === 'composer' && input !== undefined && sessionId !== undefined
            ? renderSlot('conversation.composer.dock', {})
            : null}
        </div>
        <div className={css.statusModes}>
          {sessionId === undefined ? (
            <>
              <Button variant="ghost" size="xs" className={css.project} disabled>{t('input.permissionSeat')}</Button>
              <Button variant="ghost" size="xs" className={css.project} disabled>{t('input.modelSeat')}</Button>
            </>
          ) : (
            <>
              {/* The reading arrives late, so it stands first: the controls after it keep their place. */}
              <span className={css.seat} data-session-seat="context">
                <ContextMeter useProjection={useProjection} t={t} side="top" budget={contextBudget} locked={locked} />
              </span>
              {renderSlot('conversation.input.permission', { locked })}
              <span className={css.seat} data-session-seat="model">
                {renderSlot('conversation.input.model', { locked: modelSeatLocked })}
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  )
})
