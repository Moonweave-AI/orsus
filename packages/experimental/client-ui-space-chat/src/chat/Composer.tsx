import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Button, IconChevronDownOutlineRegular, IconSendOutlineRegular, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import { insertMention, type Notice, type SpaceChatTranslate } from './model.ts'
import type { ChatMemberView } from './types.ts'
import css from './SpaceChat.module.css'
import { ComposerAdd, ComposerChips } from './ComposerAdd.tsx'
import { ChatAvatar } from './ChatPlaceholders.tsx'

/** Props of the message composer. */
export interface ComposerProps {
  /** Resident members a mention can name. */
  readonly residents: readonly ChatMemberView[]
  /** Whether the conversation offers a mention list. A direct message reaches its agent without one. */
  readonly mentions?: boolean
  /** Channel-specific prompt when the enclosing thread has a display name. */
  readonly placeholder?: string | undefined
  /** Translate in the chat namespace. */
  readonly t: SpaceChatTranslate
  /** Draft text, owned by the page so it survives a channel switch. */
  readonly draft: string
  /** Replace the draft. */
  readonly onDraft: (text: string) => void
  /** Selected channel files and references and their draft actions. */
  readonly add?: {
    readonly items: readonly { readonly id: string; readonly name: string; readonly kind: 'file' | 'reference' }[]
    readonly onFiles: (files: readonly File[], imagesOnly: boolean) => void
    readonly onReference: () => void
    readonly onRemove: (id: string) => void
    readonly problem?: Notice | undefined
  }
  /** Per-message route override in a group: who answers this message instead of the group's reply rule. */
  readonly route?: {
    /** Agents that can be chosen. */
    readonly options: readonly ChatMemberView[]
    /** Chosen agent id, or `undefined` for the group's own rule. */
    readonly value: string | undefined
    /** Label of the group's own rule, such as the lead's name. */
    readonly autoLabel: string
    /** Choose an agent, or `undefined` to follow the group's rule. */
    readonly onChange: (residentId: string | undefined) => void
  }
  /** Send the text. Resolves to a notice when the post failed, so the draft is kept; otherwise resolves to nothing. */
  readonly onSend: (content: string) => Promise<Notice | undefined>
}

/**
 * Write and send a message. Enter sends and Shift+Enter adds a line, except while an input method is composing.
 * The mention list inserts `@agent:<residentId>` at the caret. A failed send keeps the draft and shows the reason.
 * @param props - the mentionable residents, translator, and send callback.
 * @returns the composer.
 */
export function Composer({ residents, mentions = true, placeholder, t, draft, onDraft, onSend, add, route }: ComposerProps): ReactNode {
  const [menu, setMenu] = useState(false)
  const [query, setQuery] = useState<string>()
  const [highlighted, setHighlighted] = useState(0)
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<Notice>()
  const area = useRef<HTMLTextAreaElement>(null)
  const mentionButton = useRef<HTMLButtonElement>(null)
  const inflight = useRef(false)
  const wrap = useRef<HTMLDivElement>(null)
  const caret = useRef<number>()
  const canSend = draft.trim() !== '' || (add?.items.length ?? 0) > 0
  const selection = useRef({ start: 0, end: 0 })
  const menuId = useId()
  const matches = query === undefined ? residents : residents.filter(resident =>
    resident.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  const closeMenu = (): void => { setMenu(false); setQuery(undefined); setHighlighted(0) }

  const readMention = (target: HTMLTextAreaElement): void => {
    const end = target.selectionStart
    const match = target.selectionStart === target.selectionEnd && /(?:^|\s)@([^@\s:]*)$/u.exec(target.value.slice(0, end))
    if (!mentions || !match) { closeMenu(); return }
    const fragment = match[0].slice(match[0].lastIndexOf('@') + 1)
    selection.current = { start: end - fragment.length - 1, end }
    setQuery(fragment)
    setHighlighted(0)
    setMenu(true)
  }

  useLayoutEffect(() => {
    if (caret.current === undefined) return
    area.current?.focus()
    area.current?.setSelectionRange(caret.current, caret.current)
    caret.current = undefined
  }, [draft])

  const send = (): void => {
    if (inflight.current || !canSend) return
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
    if (event.nativeEvent.isComposing) return
    if (menu && query !== undefined) {
      if (event.key === 'Escape') { event.preventDefault(); closeMenu(); return }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        setHighlighted(index => Math.max(0, Math.min(matches.length - 1, index + step)))
        return
      }
      const selected = matches[highlighted]
      if (event.key === 'Enter' && !event.shiftKey && selected !== undefined) {
        event.preventDefault()
        mention(selected.id)
        return
      }
    }
    if (event.key !== 'Enter' || event.shiftKey) return
    event.preventDefault()
    send()
  }
  const mention = (residentId: string): void => {
    const next = insertMention(draft, selection.current, residentId)
    caret.current = next.caret
    onDraft(next.text)
    closeMenu()
  }
  useEffect(() => {
    if (!menu) return undefined
    const away = (event: PointerEvent): void => {
      if (!wrap.current?.contains(event.target as Node) && event.target !== area.current) closeMenu()
    }
    document.addEventListener('pointerdown', away)
    return () => { document.removeEventListener('pointerdown', away) }
  }, [menu])
  const menuKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    closeMenu()
    mentionButton.current?.focus()
  }

  return (<>
    <form className={css.composer} onSubmit={(event) => { event.preventDefault(); send() }}>
      <label className={css.composerLabel} htmlFor={`${menuId}-text`}>{t('composer.label')}</label>
      <textarea
        id={`${menuId}-text`}
        ref={area}
        className={css.textarea}
        rows={placeholder === undefined ? 2 : 1}
        value={draft}
        placeholder={placeholder ?? t('composer.placeholder')}
        aria-describedby={`${menuId}-hint`}
        readOnly={sending}
        aria-busy={sending}
        aria-controls={menu && query !== undefined ? menuId : undefined}
        aria-activedescendant={menu && query !== undefined && matches[highlighted] ? `${menuId}-${highlighted}` : undefined}
        onChange={(event) => { remember(event.target); readMention(event.target); onDraft(event.target.value) }}
        onBlur={(event) => {
          if (query === undefined) remember(event.target)
          else if (!wrap.current?.contains(event.relatedTarget)) closeMenu()
        }}
        onKeyDown={keyDown}
      />
      {add !== undefined && <ComposerChips t={t} items={add.items} busy={sending} onRemove={add.onRemove} />}
      {problem !== undefined && <p className={css.problem} role="alert">{t(problem.key, problem.params)}</p>}
      {add?.problem !== undefined && <p className={css.problem} role="alert">{t(add.problem.key, add.problem.params)}</p>}
      <div className={css.composerBar}>
        <div className={css.composerActions}>
          {add !== undefined && <ComposerAdd t={t} busy={sending} onFiles={add.onFiles} onReference={add.onReference} />}
          {route !== undefined && route.options.length > 0 && <label className={css.routePick}>
            <span>{t('composer.route')}</span>
            <select value={route.value ?? ''} disabled={sending} aria-label={t('composer.route')}
              onChange={(event) => { route.onChange(event.target.value === '' ? undefined : event.target.value) }}>
              <option value="">{t('composer.routeAuto', { name: route.autoLabel })}</option>
              {route.options.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
            </select>
          </label>}
          {mentions && <div
            ref={wrap}
            className={css.mentionWrap}
            data-typing={query !== undefined || undefined}
            onKeyDown={menuKey}
            onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) closeMenu() }}
          >
            <Button
              ref={mentionButton} variant="ghost" size="sm" aria-haspopup="true" aria-expanded={menu} aria-controls={menuId}
              onClick={() => {
                if (menu) closeMenu()
                else { setQuery(undefined); setMenu(true) }
              }}
            >
              <span aria-hidden="true">@</span>
              {t('composer.mention')}
              <IconChevronDownOutlineRegular size={12} />
            </Button>
            {menu ? (
              <ul id={menuId} className={css.mentionList} aria-label={t('composer.mentionList')}>
                {matches.length === 0 ? <li className={css.hint}>{t('composer.mentionNone')}</li> : matches.map((resident, index) => (
                  <li key={resident.id}>
                    <button id={`${menuId}-${index}`} type="button" className={css.mentionItem}
                      data-highlighted={query !== undefined && index === highlighted ? 'true' : undefined}
                      onPointerDown={(event) => { if (query !== undefined) event.preventDefault() }}
                      onClick={() => { mention(resident.id) }}><ChatAvatar member={resident} />{resident.name}</button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>}
        </div>
        <Tooltip label={t('composer.send')}>
          <Button variant="accent" size="sm" type="submit" className={css.sendButton}
            aria-label={t('composer.send')} disabled={sending || !canSend} icon={<IconSendOutlineRegular size={16} />} />
        </Tooltip>
      </div>
    </form>
    <p id={`${menuId}-hint`} className={css.composerHint}>{t(mentions ? 'composer.hint' : 'composer.hintDirect')}</p>
  </>)
}
