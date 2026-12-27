/** The Code review page: list column and the open review; below 1024 px the list is its own step. */
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, EmptyState } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale, SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { ReviewKey } from '@moonweaveai/orsus-experimental-code-review/types'
import type { CodeReviewController, CodeReviewModel } from './controller.ts'
import { Detail } from './Detail.tsx'
import { ListColumn } from './ListColumn.tsx'
import { McpAccounts } from './McpAccounts.tsx'
import type { CodeProduct } from './mcp-accounts.ts'
import { keyId, parseReviewHash, REVIEW_HASH, reviewHash } from './route.ts'
import css from './CodeReview.module.css'

/** Props the slot registration supplies. */
export type CodeReviewPageProps = PropsLocale<'codeReview'> & {
  readonly useModel: SnapshotSelectorHook<CodeReviewModel>
  readonly commands: CodeReviewController
  /** Shows the Plugins page, where code servers are connected; with `app`, that product's page. */
  readonly connect: (app?: CodeProduct) => void
}

/**
 * Render the page.
 * @param props - page state, commands, and translator.
 * @returns the page.
 */
export function CodeReviewPage({ t, useModel, commands, connect }: CodeReviewPageProps): ReactNode {
  const model = useModel(state => state)
  const searchRef = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(() => Date.now())
  // Between 1024 and 1100 px the changes take the list's room; this brings the list back.
  const [listShown, setListShown] = useState(false)
  const selected = model.selected
  const draft = selected === undefined ? undefined : model.agentReviews.get(keyId(selected))
  useEffect(() => {
    if (model.online && selected && draft?.state === 'running') return commands.followReview(selected, draft)
    return undefined
  }, [commands, draft, model.online, selected])

  // Ages are counted from the last read, so the page does not move on its own.
  useEffect(() => { setNow(Date.now()) }, [model.list.data, model.detail.data])

  useEffect(() => {
    const follow = (): void => {
      const hash = window.location.hash
      const key = parseReviewHash(hash)
      if (key !== undefined) commands.select(key)
      else if (hash.toLowerCase() === REVIEW_HASH) commands.select(undefined)
    }
    const kept = commands.source.getSnapshot().selected
    if (parseReviewHash(window.location.hash) === undefined && kept !== undefined) {
      window.history.replaceState(null, '', reviewHash(kept))
    }
    follow()
    void commands.reload()
    window.addEventListener('hashchange', follow)
    window.addEventListener('popstate', follow)
    return () => {
      window.removeEventListener('hashchange', follow)
      window.removeEventListener('popstate', follow)
    }
  }, [commands])

  const open = (key: ReviewKey): void => {
    setListShown(false)
    const hash = reviewHash(key)
    if (window.location.hash !== hash) window.history.pushState(null, '', hash)
    commands.select(key)
  }
  const back = (): void => {
    window.history.pushState(null, '', REVIEW_HASH)
    commands.select(undefined)
  }

  const data = model.list.data
  // A wide page never stands half empty: the first review opens once, and Escape can still clear the choice.
  const openedFirst = useRef(false)
  const first = data?.items[0]?.key
  useEffect(() => {
    if (first === undefined || openedFirst.current) return
    openedFirst.current = true
    if (model.selected !== undefined || parseReviewHash(window.location.hash) !== undefined) return
    if (typeof window.matchMedia !== 'function' || !window.matchMedia('(min-width: 1024px)').matches) return
    window.history.replaceState(null, '', reviewHash(first))
    commands.select(first)
  }, [commands, first, model.selected])

  const nothing = data !== undefined && data.items.length === 0 && !data.hasServer && data.notices.length === 0
    && model.query === '' && model.state === 'open' && model.provider === undefined && model.selected === undefined

  return (
    <section className={css.page} aria-label={t('title')} data-selected={model.selected !== undefined || undefined}
      data-tab={model.tab} data-list-shown={listShown || undefined}
      onKeyDown={(event) => {
        const from = event.target as Element
        if (event.defaultPrevented || from.closest('input, textarea, [role="dialog"], [role="menu"]') !== null) return
        if (event.key === '/') {
          event.preventDefault()
          searchRef.current?.querySelector('input')?.focus()
        } else if (event.key === 'Escape' && model.selected !== undefined) back()
      }}>
      {!model.online && <div className={css.notice} role="status" data-tone="warn">{t('offline')}</div>}
      {nothing
        ? (
          <>
            <McpAccounts accounts={model.linked ?? []} sourced={[]} t={t} add={connect} />
            <EmptyState illustration="code" title={t('empty.title')} body={t('empty.body')}
              action={<Button variant="primary" size="md" onClick={() => { connect() }}>{t('empty.connect')}</Button>} />
          </>
        )
        : (
          <div className={css.body}>
            <ListColumn model={model} now={now} searchRef={searchRef} t={t} actions={{
              setQuery: (query) => { commands.setQuery(query) },
              openLink: (url) => { void commands.openLink(url).then((key) => { if (key !== undefined) open(key) }) },
              setFilter: (filter) => { commands.setFilter(filter) },
              open, connect,
              more: (cursor) => { void commands.loadList(false, cursor) },
              retry: (provider) => { void commands.loadList(true, undefined, provider) },
              dismissSources: (dismissed) => { commands.dismissSources(dismissed) },
            }} />
            <div className={css.detail}>
              {model.selected === undefined
                ? <EmptyState compact illustration="code" title={t('select')} body={t('select.body')} />
                : <Detail key={reviewHash(model.selected)} model={model} commands={commands} now={now} t={t} listShown={listShown}
                  back={() => {
                    if (typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 1024px)').matches) {
                      setListShown(shown => !shown)
                    } else back()
                  }} />}
            </div>
          </div>
        )}
    </section>
  )
}
