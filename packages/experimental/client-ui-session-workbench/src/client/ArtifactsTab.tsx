/**
 * Artifacts tab (`kind: 'artifacts'`): the files the Session's turns handed to the user, each opening to its text.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/ArtifactsTab
 */

import { useEffect, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, FileCode2, FileText, Package } from 'lucide-react'
import type { SessionArtifact, SessionArtifactsValue } from '@moonweaveai/orsus-api-session-controller/types'
import { Button, EmptyState, ErrorState, SkeletonRows } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { NS } from './locales.ts'
import css from './ArtifactsTab.module.css'

/** Services injected into {@link ArtifactsTab}. */
export interface ArtifactsInjected {
  /** The Session's artifacts in turn order. */
  readonly listArtifacts: (sessionId: SessionId) => Promise<SessionArtifactsValue>
  /** Current text of one workspace file. */
  readonly readArtifact: (sessionId: SessionId, path: string, signal: AbortSignal) => Promise<string>
  /** Open the file in the Files tab. */
  readonly openArtifact: (sessionId: SessionId, path: string) => void
}

/** Full props received by {@link ArtifactsTab}. */
export type ArtifactsTabProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsLocale<typeof NS>
  & InjectFace<ArtifactsInjected>

type Listing =
  | { readonly state: 'loading' }
  | { readonly state: 'failed' }
  | { readonly state: 'ready'; readonly value: SessionArtifactsValue }

type Preview =
  | { readonly state: 'loading' }
  | { readonly state: 'failed' }
  | { readonly state: 'ready'; readonly text: string }

/** The latest artifact of each file, newest first. */
function latestByPath(artifacts: readonly SessionArtifact[]): SessionArtifact[] {
  const byPath = new Map<string, SessionArtifact>()
  for (const artifact of artifacts) byPath.set(artifact.path, artifact)
  return [...byPath.values()].reverse()
}

/**
 * Render the Session's artifacts.
 * @param props - Session scope, tab visibility, localized copy and the artifact services.
 * @returns the list, or why there is none.
 */
export function ArtifactsTab({ sessionId, useTabInfo, listArtifacts, readArtifact, openArtifact, t }: ArtifactsTabProps): ReactNode {
  const { tab } = useTabInfo()
  const [listing, setListing] = useState<Listing>({ state: 'loading' })
  const [selected, setSelected] = useState<string | null>(null)
  const [preview, setPreview] = useState<Preview>({ state: 'loading' })
  const [attempt, setAttempt] = useState(0)

  // Read again whenever the tab comes back into view, so that later turns appear.
  useEffect(() => {
    if (!tab.visible) return
    let current = true
    listArtifacts(sessionId).then((value) => {
      if (current) setListing({ state: 'ready', value })
    }, (_failed: unknown) => {
      // The tab shows the failure and offers to read again.
      if (current) setListing({ state: 'failed' })
    })
    return () => { current = false }
  }, [attempt, listArtifacts, sessionId, tab.visible])

  useEffect(() => {
    if (selected === null) return
    const controller = new AbortController()
    setPreview({ state: 'loading' })
    readArtifact(sessionId, selected, controller.signal).then((text) => {
      if (!controller.signal.aborted) setPreview({ state: 'ready', text })
    }, (_unreadable: unknown) => {
      // A deleted, binary or out-of-workspace file has no text to show.
      if (!controller.signal.aborted) setPreview({ state: 'failed' })
    })
    return () => { controller.abort() }
  }, [readArtifact, selected, sessionId])

  if (listing.state === 'loading') {
    return <div className={css.frame} data-workbench-artifacts=""><div className={css.out}><SkeletonRows label={t('artifacts.loading')} /></div></div>
  }
  if (listing.state === 'failed') {
    return (
      <div className={css.frame} data-workbench-artifacts=""><div className={css.out}>
        <ErrorState
          compact centered illustration="docs" title={t('artifacts.errorTitle')} desc={t('artifacts.error')} retryLabel={t('artifacts.retry')}
          onRetry={() => { setListing({ state: 'loading' }); setAttempt(count => count + 1) }}
        />
      </div></div>
    )
  }

  const rows = latestByPath(listing.value.artifacts)
  return (
    <div className={css.frame} data-workbench-artifacts=""><div className={css.out}>
      {rows.length === 0 && <EmptyState compact centered illustration="docs" title={t('artifacts.empty')} body={t('artifacts.emptyBody')} />}
      {rows.map((artifact) => {
        const open = selected === artifact.path
        const Icon = artifact.kind === 'changed' || /\.(?:patch|diff)$/i.test(artifact.path) ? FileCode2 : FileText
        const name = artifact.display ?? artifact.path.slice(artifact.path.lastIndexOf('/') + 1)
        return (
          <div key={artifact.path} className={css.item}>
            <button type="button" className={css.row} aria-expanded={open} title={artifact.path}
              onClick={() => { setSelected(open ? null : artifact.path) }}>
              <Icon size={16} aria-hidden="true" />
              <span className={css.name}>{name}</span>
              <span className={css.meta}>
                {artifact.kind === 'changed' ? `+${artifact.added ?? 0} −${artifact.deleted ?? 0}` : artifact.description ?? t('artifacts.presented')}
              </span>
              {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
            </button>
            {open && (
              <>
                {preview.state === 'ready'
                  ? <pre className={css.preview}>{preview.text}</pre>
                  : preview.state === 'loading'
                    ? <SkeletonRows rows={2} label={t('artifacts.loading')} />
                    : <p className={css.note}>{t('artifacts.unreadable')}</p>}
                <Button variant="secondary" size="sm" className={css.action} onClick={() => { openArtifact(sessionId, artifact.path) }}>
                  {t('artifacts.openFile')}
                </Button>
              </>
            )}
          </div>
        )
      })}
      {listing.value.expiredTurns.length > 0 && <p className={css.note}>{t('artifacts.expired')}</p>}
    </div></div>
  )
}

/**
 * The Artifacts glyph for tab-type entries.
 * @param props - size and class from the list that draws it.
 * @returns the package glyph.
 */
export function ArtifactsGlyph({ size, className }: {
  readonly size?: number | undefined
  readonly className?: string | undefined
}): ReactNode {
  return <Package size={size ?? 16} className={className} aria-hidden="true" />
}

/**
 * Tab chip title for {@link ArtifactsTab}.
 * @param props - sidebar tab title props.
 * @returns icon and localized label.
 */
export function ArtifactsTitle({ t }: PropsRuntime<'sidebar.right.pane.tab.title'> & PropsLocale<typeof NS>): ReactNode {
  return <><Package size={16} aria-hidden="true" /><span>{t('tab.artifacts')}</span></>
}
