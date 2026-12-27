/** Scope controls for sharing published Space documents. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ErrorBar, SkeletonRows, Button, IconCopyOutlineRegular, Input } from '@moonweaveai/orsus-client-ui-primitives'
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceManagementFlows.module.css'

type Audience = 'private' | 'space' | 'team'
type SharingChoice = Audience | 'link'

/** Public link state for the signed-in member managing the document. */
export interface PublicLinkState {
  readonly available: boolean
  readonly enabled: boolean
  /** Whether visitors of the open link may leave public comments; the switch is in Docs. */
  readonly comments?: boolean
  readonly reachability?: 'local-only' | 'configured'
}

/** Host commands scoped to a single document for the sharing sheet. */
export interface PublicLinkActions {
  readonly get: () => Promise<RemoteResult<PublicLinkState>>
  readonly publish: (expectedRevisionId: string, expectedTitle: string, comments: boolean) => Promise<RemoteResult<{ url: string; reachability: 'local-only' | 'configured' }>>
  readonly scope: (audience: Audience) => Promise<RemoteResult<PublicLinkState>>
}

/**
 * Manage the document's scoped audience and optional public read-only link.
 * @param props - Current audience, page-scoped commands, and localized copy.
 * @returns Sharing controls for members with permission to change visibility.
 */
export function SpacePublicLink({ audience, spaceName, revisionId, title, hasDraft, actions, t }: {
  readonly audience: Audience
  readonly spaceName: string
  readonly revisionId: string
  readonly title: string
  readonly hasDraft: boolean
  readonly actions: PublicLinkActions
  readonly t: SpaceTranslate
}): ReactNode {
  const group = useId()
  const [link, setLink] = useState<PublicLinkState>()
  const [url, setUrl] = useState<string>()
  const [publishBasis, setPublishBasis] = useState<{ revisionId: string; title: string }>()
  const changed = publishBasis !== undefined && (publishBasis.revisionId !== revisionId || publishBasis.title !== title)
  const confirmPublication = (): void => { setPublishBasis({ revisionId, title }) }
  const [failure, setFailure] = useState(false)
  const [copy, setCopy] = useState<'copied' | 'failed'>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void actions.get().then((result) => {
      if (controller.signal.aborted) return
      if (result.ok) setLink(result.value)
      else setFailure(true)
    }, () => { if (!controller.signal.aborted) setFailure(true) })
    return () => { controller.abort() }
  }, [actions, retry])

  const update = async (next: SharingChoice): Promise<void> => {
    if (link === undefined || pending.current
      || next === 'link' && (!link.available || publishBasis === undefined || hasDraft || changed)) return
    pending.current = true
    setBusy(true)
    setFailure(false)
    setCopy(undefined)
    try {
      if (next === 'link') {
        const comments = link.comments === true
        const published = await actions.publish(revisionId, title, comments)
        if (!published.ok) throw new Error(published.error.message)
        setUrl(published.value.url)
        setLink({ available: true, enabled: true, comments, reachability: published.value.reachability })
      } else {
        const scoped = await actions.scope(next)
        if (!scoped.ok) throw new Error(scoped.error.message)
        setUrl(undefined)
        setLink(scoped.value)
      }
      setPublishBasis(undefined)
    } catch {
      setLink(undefined)
      setUrl(undefined)
      setPublishBasis(undefined)
      setFailure(true)
      setRetry(value => value + 1)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  if (link === undefined) return <div aria-busy={!failure}>
    {failure ? <>
      <ErrorBar>{t('space.publicLinkError')}</ErrorBar>
      <Button size="sm" variant="ghost" onClick={() => { setFailure(false); setRetry(value => value + 1) }}>{t('editor.retry')}</Button>
    </> : <SkeletonRows rows={2} label={t('space.publicLinkLoading')} />}
  </div>
  const current = link.enabled && link.available ? 'link' : audience
  const options: readonly SharingChoice[] = [
    'private',
    'space',
    ...(audience === 'team' ? ['team'] as const : []),
    ...(link.available ? ['link'] as const : []),
  ]
  return <section className={css.sharingChoices}>
    <fieldset disabled={busy} className={css.sharingGroup}>
      <legend>{t('shell.audience')}</legend>
      {options.map(option => <label key={option} className={css.sharingChoice}>
        <input type="radio" name={group} value={option} checked={(publishBasis === undefined ? current : 'link') === option}
          onChange={() => {
            if (option === current) setPublishBasis(undefined)
            else if (option === 'link') confirmPublication()
            else void update(option)
          }} />
        <span><strong>{option === 'space' && spaceName !== '' ? t('space.everyoneInSpace', { name: spaceName })
          : t(option === 'link' ? 'space.publicLinkAudience' : `audience.${option}`)}</strong>
        <small>{t(option === 'link' ? 'space.publicLinkReadOnly' : `space.audienceDescription.${option}`)}</small></span>
      </label>)}
    </fieldset>
    {publishBasis !== undefined && <div className={css.sharingConfirmation}>
      <p>{t(link.enabled ? 'space.publicLinkReplaceConfirm' : 'space.publicLinkConfirm')}</p>
      {hasDraft ? <p role="status">{t('space.publicLinkSaveFirst')}</p> : changed
        ? <p role="status">{t('space.publicLinkVersionChanged')}</p> : null}
      <div className={css.sharingConfirmationActions}>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setPublishBasis(undefined) }}>{t('confirm.cancel')}</Button>
        <Button size="sm" variant="primary" disabled={busy || hasDraft || changed} onClick={() => { void update('link') }}>
          {t(link.enabled ? 'space.publicLinkReplace' : 'space.publicLinkPublish')}
        </Button>
      </div>
    </div>}
    {link.available && link.enabled && link.reachability === 'local-only' && <p>{t('space.publicLinkLocal')}</p>}
    {link.available && link.enabled && publishBasis === undefined && <Button size="sm" variant="ghost" disabled={busy} onClick={() => { confirmPublication() }}>
      {t('space.publicLinkReplace')}
    </Button>}
    {link.available && link.enabled && url !== undefined && <div className={css.sharingLink}>
      <Input readOnly value={url} data-space-public-link aria-label={t('space.publicLinkUrl')} onFocus={(event) => { event.target.select() }} />
      <Button variant="secondary" size="sm" disabled={busy} icon={<IconCopyOutlineRegular size={16} />} onClick={() => {
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- Insecure contexts omit the clipboard that the DOM types require.
        if (navigator.clipboard === undefined) { setCopy('failed'); return }
        void navigator.clipboard.writeText(url).then(() => { setCopy('copied') }, () => { setCopy('failed') })
      }}>{t('space.publicLinkCopy')}</Button>
    </div>}
    {link.available && link.enabled && <p>{t('space.publicLinkScopeHelp')}</p>}
    {copy !== undefined && <p role="status">{t(copy === 'copied' ? 'space.publicLinkCopied' : 'space.publicLinkCopyFailed')}</p>}
    {failure && <ErrorBar>{t('space.publicLinkError')}</ErrorBar>}
  </section>
}
