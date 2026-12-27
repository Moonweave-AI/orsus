/** Portable source links and exact, read-only reference destinations in the main workspace. */
import { useState } from 'react'
import { ErrorBar, EmptyState, Button, MarkdownText, IconLinkOutlineRegular, IconChevronRightOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import { contentReferenceLink, parseContentReferenceLink } from '@moonweaveai/orsus-space/references'
import type { SpaceResolvedContentReference } from '@moonweaveai/orsus-api-space-controller/types'
import { spaceFailureText } from './SpaceErrorBanner.tsx'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceContentReference.module.css'

/**
 * Copy a portable reference while keeping clipboard failures visible beside the source.
 * @param props - exact target, readable label, and localized copy.
 * @returns the copy control and its operation result.
 */
export function CopyContentReference({ url, label, t }: { readonly url: string; readonly label: string; readonly t: SpaceTranslate }) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null)
  const [copiedUrl, setCopiedUrl] = useState(url)
  if (copiedUrl !== url) { setCopiedUrl(url); setResult(null) }
  return <span className={css.copy}>
    <Button size="sm" variant="ghost" onClick={() => {
      const text = `[${label.replace(/[\\\[\]]/g, '\\$&')}](${url})`
      void navigator.clipboard.writeText(text).then(() => { setResult('copied') }, () => { setResult('failed') })
    }}><IconLinkOutlineRegular size={16} />{t('reference.copy')}</Button>
    {result === null ? null : <span role={result === 'failed' ? 'alert' : 'status'}>
      {t(result === 'copied' ? 'reference.copied' : 'reference.copyFailed')}
    </span>}
  </span>
}

/**
 * Show a pinned paragraph or file selection without editing a different current revision.
 * @param props - authorized exact source and navigation back to its current document.
 * @returns a full-size main-content view, not a nested dialog.
 */
export function SpaceContentReference({ resolved, t, onOpen }: {
  readonly resolved: SpaceResolvedContentReference
  readonly t: SpaceTranslate
  readonly onOpen: (url: string) => Promise<void>
}) {
  const [error, setError] = useState<string | null>(null)
  const { anchor: _anchor, ...reference } = resolved.reference.type === 'session'
    ? { ...resolved.reference, anchor: undefined } : resolved.reference
  const current = reference.type === 'page' ? { type: reference.type, spaceId: reference.spaceId, pageId: reference.pageId }
    : reference.type === 'project' ? { type: reference.type, spaceId: reference.spaceId, mountId: reference.mountId,
      path: reference.path, kind: reference.kind } : reference
  return <section className={css.reference} onClickCapture={(event) => {
    const anchor = event.target instanceof Element ? event.target.closest('a') : null
    const url = anchor?.getAttribute('href') ?? ''
    if (parseContentReferenceLink(url) === null) return
    event.preventDefault(); event.stopPropagation()
    void onOpen(url).catch((failure: unknown) => { setError(spaceFailureText(failure, t)) })
  }}>
    <header><h1>{resolved.title}</h1><CopyContentReference url={resolved.url} label={resolved.title} t={t} />
      <Button size="sm" variant="ghost" onClick={() => {
        void onOpen(contentReferenceLink(current)).catch((failure: unknown) => {
          setError(spaceFailureText(failure, t))
        })
      }}><IconChevronRightOutlineRegular size={16} />{t('reference.openSource')}</Button>
    </header>
    <p className={css.notice}>{t('reference.pinned')}</p>
    {error === null ? null : <ErrorBar>{error}</ErrorBar>}
    {resolved.selectedText === null ? null : <blockquote className={css.selection} aria-label={t('reference.selection')}>
      <MarkdownText text={resolved.selectedText} labels={{ code: { copyLabel: t('markdown.copy'), copiedLabel: t('markdown.copied') },
        footnotes: t('markdown.footnotes') }} />
    </blockquote>}
    {resolved.body?.kind === 'text' ? <div className={css.body}>
      {resolved.body.mediaType === 'text/markdown' || (resolved.kind === 'page' && resolved.page.bodyKind === 'prose') ? <MarkdownText text={resolved.body.text}
        labels={{ code: { copyLabel: t('markdown.copy'), copiedLabel: t('markdown.copied') }, footnotes: t('markdown.footnotes') }} />
        : <pre>{resolved.body.text}</pre>}
    </div> : <EmptyState compact illustration="docs" title={t('reference.nonTextTitle')} body={t('reference.nonText')} />}
  </section>
}
