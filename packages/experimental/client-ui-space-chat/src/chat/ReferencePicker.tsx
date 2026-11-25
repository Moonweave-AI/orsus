/** Discover the file and Session links the verified channel member can cite. */
import { useEffect, useState } from 'react'
import { Button, IconLinkOutlineRegular, Input, Sheet } from '@moonweaveai/dsh-client-ui-primitives'
import { failureNotice, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import type { ChatReferencesResult } from './types.ts'
import css from './SpaceChat.module.css'

/** Reference metadata from the authorized candidate list. */
export type ChatDraftReference = ChatReferencesResult['items'][number]

interface Props {
  readonly channelId: string
  readonly port: Pick<SpaceChatPort, 'listReferences'>
  readonly accessSignal: AbortSignal | undefined
  readonly t: SpaceChatTranslate
  readonly onPick: (reference: ChatDraftReference) => void
  readonly onClose: () => void
}

/**
 * Pick a reference through the authorized Chat search endpoint.
 * @param props - Active channel, access lifetime, and draft selection.
 * @returns The searchable reference sheet.
 */
export function ReferencePicker({ channelId, port, accessSignal, t, onPick, onClose }: Props) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<
    | { readonly query: string; readonly items: readonly ChatDraftReference[] }
    | { readonly query: string; readonly problem: Notice }
  >()
  useEffect(() => {
    const request = new AbortController()
    const signal = accessSignal === undefined ? request.signal : AbortSignal.any([request.signal, accessSignal])
    if (signal.aborted) return
    void port.listReferences({ channelId, query }, signal).then((response) => {
      if (signal.aborted) return
      setResult(response.ok ? { query, items: response.value.items } : { query, problem: failureNotice(response.error) })
    }, () => { if (!signal.aborted) setResult({ query, problem: { key: 'composer.referencesFailed' } }) })
    return () => { request.abort() }
  }, [accessSignal, channelId, port, query])

  return <Sheet open title={t('composer.pickReference')} closeLabel={t('composer.closeReferences')} onClose={onClose}>
    <div className={css.referencePicker}>
      <Input type="search" value={query} placeholder={t('composer.searchReference')} aria-label={t('composer.searchReference')}
        onChange={(event) => { setQuery(event.currentTarget.value) }} />
      {result?.query !== query ? <p className={css.hint} role="status">{t('page.loading')}</p> : 'problem' in result ? <p role="alert" className={css.problem}>
        {t(result.problem.key, result.problem.params)}
      </p> : result.items.length === 0 ? <p className={css.hint}>{t('composer.emptyReferences')}</p> : <ul>
        {result.items.map(reference => <li key={reference.url}>
          <Button variant="ghost" icon={<IconLinkOutlineRegular size={16} />}
            onClick={() => { onPick(reference) }}>{reference.label}</Button>
        </li>)}
      </ul>}
    </div>
  </Sheet>
}
