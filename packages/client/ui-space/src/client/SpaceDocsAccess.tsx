/** Docs surfaces over the Space access-request, template and block-author Remotes. */
import { useCallback, useEffect, useState } from 'react'
import { Button, Input } from '@moonweaveai/cantilune-client-ui-primitives'
import type { AccessRequestRecord, BlockAuthor, PageRecord } from '@moonweaveai/cantilune-space/types'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceDocsAccess.module.css'

/** Access level a request names. */
export type DocsAccessLevel = AccessRequestRecord['level']

/** An open request as the deciding human reads it, with the page title only deciders see. */
export type DocsAccessRequest = AccessRequestRecord & { readonly id: string; readonly pageTitle: string }

/** Host operations of the Docs surfaces. Each rejects with the Host's message when the Host refuses. */
export interface SpaceDocsPort {
  /**
   * Ask the page's managers for access the caller lacks.
   * @param request - Space, page, requester, wanted level and an optional note.
   * @returns the open request.
   */
  requestAccess(
    request: { spaceId: string; pageId: string; actorId: string; level: DocsAccessLevel; note?: string },
  ): Promise<AccessRequestRecord & { id: string }>
  /**
   * List the open requests the actor may decide.
   * @param request - Space and deciding human.
   * @returns open requests, oldest first.
   */
  listAccessRequests(request: { spaceId: string; actorId: string }): Promise<readonly DocsAccessRequest[]>
  /**
   * Approve or deny one request.
   * @param request - request id, deciding human, outcome, and the granted level (never above the requested one).
   * @returns the closed request.
   */
  decideAccessRequest(
    request: { requestId: string; actorId: string; decision: 'approved' | 'denied'; level?: DocsAccessLevel },
  ): Promise<AccessRequestRecord & { id: string }>
  /**
   * Withdraw the caller's own open request.
   * @param request - request id and its requester.
   * @returns the withdrawn request.
   */
  withdrawAccessRequest(request: { requestId: string; actorId: string }): Promise<AccessRequestRecord & { id: string }>
  /**
   * List the template pages the actor can read.
   * @param request - Space and reader.
   * @returns template pages, newest first.
   */
  listTemplates(request: { spaceId: string; actorId: string }): Promise<readonly (PageRecord & { id: string })[]>
  /**
   * Attribute each block of a prose page to the principal whose revision last changed it.
   * @param request - readable page and reader.
   * @returns one entry per block of the head revision.
   */
  blockAuthors(request: { pageId: string; actorId: string }): Promise<readonly BlockAuthor[]>
}

const LEVELS: readonly DocsAccessLevel[] = ['read', 'comment', 'write']

/** Run one Host call and report a refusal as text. */
function useCall<T>(): {
  readonly busy: boolean
  readonly error: string | null
  readonly run: (call: () => Promise<T>) => Promise<T | undefined>
} {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = useCallback(async (call: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true)
    setError(null)
    try {
      return await call()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      return undefined
    } finally {
      setBusy(false)
    }
  }, [])
  return { busy, error, run }
}

/**
 * Open access requests for the people who may decide them. A decision cannot be undone from here; the requester is
 * told by the Host.
 * @param props - the port, the Space and deciding human, the display name lookup and copy.
 * @returns the request list, or a status line when there is none.
 */
export function AccessRequests({ port, spaceId, actorId, nameOf, t }: {
  readonly port: SpaceDocsPort
  readonly spaceId: string
  readonly actorId: string
  readonly nameOf: (principalId: string) => string
  readonly t: SpaceTranslate
}) {
  const [requests, setRequests] = useState<readonly DocsAccessRequest[] | null>(null)
  const [levels, setLevels] = useState<Readonly<Record<string, DocsAccessLevel>>>({})
  const load = useCall<readonly DocsAccessRequest[]>()
  const decide = useCall<unknown>()
  const refresh = useCallback(async () => {
    const next = await load.run(() => port.listAccessRequests({ spaceId, actorId }))
    if (next !== undefined) setRequests(next)
  }, [port, spaceId, actorId, load.run])
  useEffect(() => { void refresh() }, [refresh])
  const decideOne = async (request: DocsAccessRequest, decision: 'approved' | 'denied'): Promise<void> => {
    const level = levels[request.id] ?? request.level
    const done = await decide.run(() => port.decideAccessRequest({ requestId: request.id, actorId, decision,
      ...(decision === 'approved' ? { level } : {}) }))
    if (done !== undefined) await refresh()
  }
  return <section className={css.requests} aria-label={t('docs.requests.title')}>
    <h2>{t('docs.requests.title')}</h2>
    {load.error === null ? null : <p role="alert" className={css.error}>{load.error}</p>}
    {decide.error === null ? null : <p role="alert" className={css.error}>{decide.error}</p>}
    {requests === null ? <p role="status">{t('docs.requests.loading')}</p>
      : requests.length === 0 ? <p className={css.hint}>{t('docs.requests.none')}</p>
        : <ul>{requests.map(request => <li key={request.id}>
          <p>{t('docs.requests.line', { name: nameOf(request.requesterId), page: request.pageTitle, level: t(`docs.level.${request.level}`) })}</p>
          {request.note === '' ? null : <p className={css.note}>{request.note}</p>}
          <label>{t('docs.requests.grant')}
            <select value={levels[request.id] ?? request.level} disabled={decide.busy}
              onChange={(event) => { setLevels(current => ({ ...current, [request.id]: event.target.value as DocsAccessLevel })) }}>
              {LEVELS.slice(0, LEVELS.indexOf(request.level) + 1).map(level => <option key={level} value={level}>{t(`docs.level.${level}`)}</option>)}
            </select></label>
          <Button size="sm" variant="primary" disabled={decide.busy} onClick={() => { void decideOne(request, 'approved') }}>{t('docs.requests.approve')}</Button>
          <Button size="sm" variant="ghost" disabled={decide.busy} onClick={() => { void decideOne(request, 'denied') }}>{t('docs.requests.deny')}</Button>
        </li>)}</ul>}
  </section>
}

/**
 * Ask for more access to a page the viewer can only read. The request stays open until a manager decides or the
 * viewer withdraws it.
 * @param props - the port, Space, page, requester and copy.
 * @returns the request form, then the pending request with its withdraw command.
 */
export function RequestAccess({ port, spaceId, pageId, actorId, t }: {
  readonly port: SpaceDocsPort
  readonly spaceId: string
  readonly pageId: string
  readonly actorId: string
  readonly t: SpaceTranslate
}) {
  const [level, setLevel] = useState<DocsAccessLevel>('write')
  const [note, setNote] = useState('')
  const [open, setOpen] = useState<{ readonly id: string } | null>(null)
  const call = useCall<{ id: string }>()
  if (open !== null) {
    return <p className={css.pending} role="status">{t('docs.request.pending')}
      <Button size="sm" variant="ghost" disabled={call.busy} onClick={() => {
        void call.run(() => port.withdrawAccessRequest({ requestId: open.id, actorId }))
          .then((done) => { if (done !== undefined) setOpen(null) })
      }}>{t('docs.request.withdraw')}</Button>
      {call.error === null ? null : <span role="alert" className={css.error}>{call.error}</span>}
    </p>
  }
  return <form className={css.request} onSubmit={(event) => {
    event.preventDefault()
    void call.run(() => port.requestAccess({ spaceId, pageId, actorId, level, ...(note.trim() === '' ? {} : { note: note.trim() }) }))
      .then((created) => { if (created !== undefined) setOpen({ id: created.id }) })
  }}>
    <label>{t('docs.request.level')}
      <select value={level} onChange={(event) => { setLevel(event.target.value as DocsAccessLevel) }}>
        {LEVELS.map(value => <option key={value} value={value}>{t(`docs.level.${value}`)}</option>)}
      </select></label>
    <Input value={note} maxLength={500} aria-label={t('docs.request.note')} placeholder={t('docs.request.note')}
      onChange={(event) => { setNote(event.target.value) }} />
    <Button size="sm" type="submit" disabled={call.busy}>{t('docs.request.send')}</Button>
    {call.error === null ? null : <p role="alert" className={css.error}>{call.error}</p>}
  </form>
}

/**
 * Who last changed each block of a page, as a count per person.
 * @param props - the port, page, reader, display name lookup and copy.
 * @returns a collapsible list of authors.
 */
export function BlockAuthors({ port, pageId, actorId, nameOf, t }: {
  readonly port: SpaceDocsPort
  readonly pageId: string
  readonly actorId: string
  readonly nameOf: (principalId: string) => string
  readonly t: SpaceTranslate
}) {
  const [authors, setAuthors] = useState<readonly BlockAuthor[] | null>(null)
  const call = useCall<readonly BlockAuthor[]>()
  return <details className={css.authors} onToggle={(event) => {
    if (event.currentTarget.open && authors === null) {
      void call.run(() => port.blockAuthors({ pageId, actorId })).then((next) => { if (next !== undefined) setAuthors(next) })
    }
  }}>
    <summary>{t('docs.authors.title')}</summary>
    {call.error === null ? null : <p role="alert" className={css.error}>{call.error}</p>}
    {authors === null ? (call.busy ? <p role="status">{t('docs.requests.loading')}</p> : null)
      : authors.length === 0 ? <p className={css.hint}>{t('docs.authors.none')}</p>
        : <ul>{countAuthors(authors).map(([id, blocks]) => <li key={id ?? ''}>
          {t('docs.authors.line', { name: id === null ? t('docs.authors.unknown') : nameOf(id), count: blocks })}</li>)}</ul>}
  </details>
}

/**
 * Group block authors by person.
 * @param authors - one entry per block.
 * @returns authors with their block counts, most blocks first; the unknown author sorts last on equal counts.
 */
export function countAuthors(authors: readonly BlockAuthor[]): readonly (readonly [string | null, number])[] {
  const counts = new Map<string | null, number>()
  for (const author of authors) counts.set(author.authorId, (counts.get(author.authorId) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] === null ? 1 : b[0] === null ? -1 : a[0].localeCompare(b[0])))
}

/**
 * The template library: pages the reader may use as a starting point.
 * @param props - the port, Space, reader, open command and copy.
 * @returns the template list.
 */
export function TemplateLibrary({ port, spaceId, actorId, onOpen, t }: {
  readonly port: SpaceDocsPort
  readonly spaceId: string
  readonly actorId: string
  readonly onOpen: (pageId: string) => void
  readonly t: SpaceTranslate
}) {
  const [pages, setPages] = useState<readonly (PageRecord & { id: string })[] | null>(null)
  const call = useCall<readonly (PageRecord & { id: string })[]>()
  const { run } = call
  useEffect(() => {
    void run(() => port.listTemplates({ spaceId, actorId })).then((next) => { if (next !== undefined) setPages(next) })
  }, [port, spaceId, actorId, run])
  return <section className={css.templates} aria-label={t('docs.templates.title')}>
    <h2>{t('docs.templates.title')}</h2>
    {call.error === null ? null : <p role="alert" className={css.error}>{call.error}</p>}
    {pages === null ? <p role="status">{t('docs.requests.loading')}</p>
      : pages.length === 0 ? <p className={css.hint}>{t('docs.templates.none')}</p>
        : <ul>{pages.map(page => <li key={page.id}>
          <Button size="sm" variant="ghost" onClick={() => { onOpen(page.id) }}>{page.title}</Button>
          <time dateTime={page.updatedAt}>{new Date(page.updatedAt).toLocaleDateString()}</time>
        </li>)}</ul>}
  </section>
}
