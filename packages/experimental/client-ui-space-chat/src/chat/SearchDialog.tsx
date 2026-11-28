/** Command-K search over conversations and messages, inside Messages. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Input, Modal } from '@moonweaveai/dsh-client-ui-primitives'
import { failureNotice, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import type { ChatChannelView, ChatSearchResult } from './types.ts'
import css from './SpaceChat.module.css'

/** Wait after typing before the Host is asked, so one burst of keys is one search. */
const SEARCH_DELAY_MS = 200

/**
 * Search dialog. Conversation names filter locally on every key; messages are searched by the Host once typing pauses.
 * @param props - conversations, port, copy, and the open command.
 * @returns the modal.
 */
export function SearchDialog({ channels, port, t, accessSignal, onOpen, onClose }: {
  readonly channels: readonly ChatChannelView[]
  readonly port: SpaceChatPort
  readonly t: SpaceChatTranslate
  readonly accessSignal: AbortSignal | undefined
  readonly onOpen: (channelId: string) => void
  readonly onClose: () => void
}): ReactNode {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<ChatSearchResult>()
  const [notice, setNotice] = useState<Notice>()
  const input = useRef<HTMLInputElement>(null)
  const needle = query.trim().toLowerCase()
  const named = useMemo(() => needle === '' ? [] : channels.filter(channel => channel.name.toLowerCase().includes(needle)).slice(0, 8), [channels, needle])
  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => {
    setResult(undefined)
    setNotice(undefined)
    if (needle.length < 2) return
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([controller.signal, accessSignal])
    const timer = setTimeout(() => {
      void port.searchMessages({ query: query.trim() }, signal).then((response) => {
        if (signal.aborted) return
        if (response.ok) setResult(response.value)
        else setNotice(failureNotice(response.error))
      }, () => { if (!signal.aborted) setNotice({ key: 'error.generic' }) })
    }, SEARCH_DELAY_MS)
    return () => { clearTimeout(timer); controller.abort() }
  }, [needle, port, query, accessSignal])
  const tag = t('locale.tag')
  return <Modal open title={t('search.title')} closeLabel={t('action.cancel')} onClose={onClose}>
    <div className={css.search}>
      <Input ref={input} value={query} aria-label={t('search.placeholder')} placeholder={t('search.placeholder')} autoComplete="off"
        onChange={(event) => { setQuery(event.target.value) }} />
      {needle === '' && <p className={css.hint}>{t('search.hint')}</p>}
      {named.length > 0 && <section aria-label={t('search.conversations')}>
        <h3>{t('search.conversations')}</h3>
        <ul>{named.map(channel => <li key={channel.id}>
          <button type="button" onClick={() => { onOpen(channel.id) }}>{t('search.open', { name: channel.name })}</button>
        </li>)}</ul>
      </section>}
      {result !== undefined && <section aria-label={t('search.messages')}>
        <h3>{t('search.messages')}</h3>
        {result.items.length === 0 && named.length === 0 ? <p className={css.hint}>{t('search.none')}</p> : <ul>
          {result.items.map(item => <li key={item.messageId}>
            <button type="button" onClick={() => { onOpen(item.channelId) }}>
              <strong>{item.channelName}</strong> <span>{item.author.name}</span>
              <time dateTime={new Date(item.createdAt).toISOString()}>{new Date(item.createdAt).toLocaleDateString(tag)}</time>
              <span className={css.rowPreview}>{item.snippet}</span>
            </button>
          </li>)}
        </ul>}
        {result.hasMore && <p className={css.hint}>{t('search.more')}</p>}
      </section>}
      {notice !== undefined && <p className={css.problem} role="alert">{t(notice.key, notice.params)}</p>}
    </div>
  </Modal>
}
