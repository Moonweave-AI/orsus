import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Button, IconSendOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import { insertMention, type Notice, type SpaceChatTranslate } from './model.ts'
import type { ChatMemberView } from './types.ts'
import css from './SpaceChat.module.css'

/** Props of the message composer. */
export interface ComposerProps {
  /** Resident members a mention can name. */
  readonly residents: readonly ChatMemberView[]
  /** Translate in the chat namespace. */
  readonly t: SpaceChatTranslate
  /** Draft text, owned by the page so it survives a channel switch. */
  readonly draft: string
  /** Replace the draft. */
  readonly onDraft: (text: string) => void
  /** Send the text. Resolves to a notice when the post failed, so the draft is kept; otherwise resolves to nothing. */
  readonly onSend: (content: string) => Promise<Notice | undefined>
}

/**
 * Write and send a message. Enter sends and Shift+Enter adds a line, except while an input method is composing.
 * The mention list inserts `@agent:<residentId>` at the caret. A failed send keeps the draft and shows the reason.
 * @param props - the mentionable residents, translator, and send callback.
 * @returns the composer.
 */
export function Composer({ residents, t, draft, onDraft, onSend }: ComposerProps): ReactNode {
  const [menu, setMenu] = useState(false)
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<Notice>()
  const area = useRef<HTMLTextAreaElement>(null)
  const mentionButton = useRef<HTMLButtonElement>(null)
  const inflight = useRef(false)
  const wrap = useRef<HTMLDivElement>(null)
  const caret = useRef<number>()
  const selection = useRef({ start: 0, end: 0 })
  const menuId = useId()

  useLayoutEffect(() => {
    if (caret.current === undefined) return
    area.current?.focus()
    area.current?.setSelectionRange(caret.current, caret.current)
    caret.current = undefined
  }, [draft])

  const send = (): void => {
    if (inflight.current || draft.trim() === '') return
    inflight.current = true
    setSending(true)
    setProblem(undefined)
    void onSend(draft).then((notice) => {
      inflight.current = false
      setSending(false)
      setProblem(notice)
    })
  }
  const remember = (target: HTMLTextAreaElement): void => {
    selection.current = { start: target.selectionStart, end: target.selectionEnd }
  }
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    send()
  }
  const mention = (residentId: string): void => {
    const next = insertMention(draft, selection.current, residentId)
    caret.current = next.caret
    onDraft(next.text)
    setMenu(false)
  }
  useEffect(() => {
    if (!menu) return undefined
    const away = (event: PointerEvent): void => {
      if (!wrap.current?.contains(event.target as Node)) setMenu(false)
    }
    document.addEventListener('pointerdown', away)
    return () => { document.removeEventListener('pointerdown', away) }
  }, [menu])
  const menuKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    setMenu(false)
    mentionButton.current?.focus()
  }

  return (
    <form className={css.composer} onSubmit={(event) => { event.preventDefault(); send() }}>
      <label className={css.composerLabel} htmlFor={`${menuId}-text`}>{t('composer.label')}</label>
      <textarea
        id={`${menuId}-text`}
        ref={area}
        className={css.textarea}
        rows={2}
        value={draft}
        placeholder={t('composer.placeholder')}
        aria-describedby={`${menuId}-hint`}
        readOnly={sending}
        aria-busy={sending}
        onChange={(event) => { remember(event.target); onDraft(event.target.value) }}
        onBlur={(event) => { remember(event.target) }}
        onKeyDown={keyDown}
      />
      <p id={`${menuId}-hint`} className={css.hint}>{t('composer.hint')}</p>
      {problem === undefined ? null : <p className={css.problem} role="alert">{t(problem.key, problem.params)}</p>}
      <div className={css.composerBar}>
        <div
          ref={wrap}
          className={css.mentionWrap}
          onKeyDown={menuKey}
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setMenu(false) }}
        >
          <Button
            ref={mentionButton} variant="ghost" size="sm" aria-haspopup="true" aria-expanded={menu} aria-controls={menuId}
            onClick={() => { setMenu(open => !open) }}
          >
            {t('composer.mention')}
          </Button>
          {menu ? (
            <ul id={menuId} className={css.mentionList} aria-label={t('composer.mentionList')}>
              {residents.length === 0 ? <li className={css.hint}>{t('composer.mentionNone')}</li> : residents.map(resident => (
                <li key={resident.id}>
                  <button type="button" className={css.mentionItem} onClick={() => { mention(resident.id) }}>{resident.name}</button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <Button variant="primary" size="sm" type="submit" disabled={sending || draft.trim() === ''} icon={<IconSendOutlineRegular size={16} />}>
          {t('composer.send')}
        </Button>
      </div>
    </form>
  )
}
