/**
 * `connectorToolView`: conversation card for the `connector_call` tool in the `tool.call.toolview` keyed slot.
 * Renders one quiet line with the app mark, what was done in words, and the call state; when opened, renders
 * `ResultBlock` or `DraftBlock` using the app's `presentation` fetched once from `ctx.remote.integrations.directory()`.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/app-views/ConnectorToolView
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Context } from '@moonweaveai/cordis'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { ErrorBar, Button, DisclosureRow, IconInspectOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { BrandAppMark } from '../BrandAppMark.tsx'
import integrationsRemote from '@moonweaveai/orsus-experimental-integrations/remote'
import type { AppView, DirectoryView, OperationView } from '@moonweaveai/orsus-experimental-integrations'
import type { ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import { SharedDirectory } from '../directory/shared-directory.ts'
import {
  humanizeOperation, parseConnectorSlice, stateCopy, type ConnectorToolBlockLike,
} from './connector-model.ts'
import { DraftBlock } from './DraftBlock.tsx'
import {
  APP_VIEWS_NS, appViewsEn, appViewsZh, pickLocalText, useAppViewsLocale, type AppViewsKey, type AppViewsT,
} from './locales.ts'
import { ResultBlock } from './ResultBlock.tsx'
import css from './app-views.module.css'

export type { ConnectorToolBlockLike }

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Copy of the `connector_call` tool card and shared app views. */
    appViews: AppViewsKey
  }
}

/** Props accepted by {@link ConnectorToolRow}, compatible with `ToolCallViewProps`. */
export interface ConnectorToolRowProps {
  /** Current tool lifecycle phase. */
  readonly phase: 'preparing' | 'start' | 'result'
  /** Raw tool call or settled result block. */
  readonly block: ConnectorToolBlockLike
  /** Framework disclosure hook when rendered inside `ToolCallTree`. */
  readonly useDisclosure?: (() => { readonly expanded: boolean; readonly toggle: () => void }) | undefined
  /** Optional trajectory inspector callback. */
  readonly inspect?: (() => void) | undefined
  /** Optional translator injected by the slot renderer. */
  readonly t?: AppViewsT | undefined
  /** Selector hook over the plugin-cached `DirectoryView`. */
  readonly useDirectory?: (<Selected>(selector: (dir: DirectoryView | null) => Selected) => Selected) | undefined
  /** Trigger the single lazy `directory()` load once a card is mounted. */
  readonly ensureDirectory?: (() => void) | undefined
}

/**
 * Render one `connector_call` row in a conversation.
 * @param props - tool call block, disclosure hook, directory hook, and translator.
 * @returns quiet one-line summary expanding to `ResultBlock` or `DraftBlock`.
 */
export function ConnectorToolRow(props: ConnectorToolRowProps): ReactNode {
  const { phase, block, inspect, useDirectory, ensureDirectory } = props
  const { t, zh } = useAppViewsLocale(props.t)
  const directory = useDirectory === undefined ? null : useDirectory(dir => dir)
  const [openCallId, setOpenCallId] = useState<string | null>(null)
  const fallbackOpen = openCallId === block.callId
  const disclosure = props.useDisclosure?.()
  const userOpen = disclosure === undefined ? fallbackOpen : disclosure.expanded
  const toggleUserOpen = disclosure === undefined
    ? () => { setOpenCallId(curr => (curr === block.callId ? null : block.callId)) }
    : disclosure.toggle
  const [toggledCallId, setToggledCallId] = useState<string | null>(null)
  const toggledAfterAuto = toggledCallId === block.callId

  useEffect(() => {
    if (phase !== 'preparing') ensureDirectory?.()
  }, [phase, ensureDirectory])

  const slice = useMemo(() => parseConnectorSlice(phase, block), [phase, block])
  const connectionView: ConnectionView | undefined = useMemo(
    () => directory?.connections.find(item => item.id === slice.connectionId),
    [directory, slice.connectionId],
  )
  const resolvedAppId = slice.appId !== '' ? slice.appId : (connectionView?.app ?? '')
  const appView: AppView | undefined = useMemo(
    () => directory?.apps.find(item => item.id === resolvedAppId),
    [directory, resolvedAppId],
  )
  const operationView: OperationView | undefined = useMemo(
    () => appView?.operations.find(item => item.id === slice.operationId),
    [appView, slice.operationId],
  )

  const appDisplayName = appView?.name ?? (resolvedAppId !== '' ? resolvedAppId : t('tool.connectedApp'))
  const opWords = operationView !== undefined ? pickLocalText(operationView.title, zh) : humanizeOperation(slice.operationId)
  const lineTitle = phase === 'preparing'
    ? t('tool.preparing')
    : [appView?.name ?? (resolvedAppId || connectionView?.label), opWords].filter(Boolean).join(' · ') || 'connector_call'

  const status = stateCopy(slice.state, t)
  const autoOpen = slice.state === 'error' || slice.state === 'unknown'
  const presentation = appView?.presentation
  const resultView = presentation?.results[slice.operationId]
  const draftView = presentation?.drafts?.[slice.operationId]
  const isMutation = (operationView !== undefined && operationView.effect !== 'read') || draftView !== undefined

  const expandable = phase !== 'preparing' && (
    slice.hasResultData || slice.hasInput || slice.state === 'unknown' || slice.state === 'error'
  )
  const open = expandable && (toggledAfterAuto ? userOpen : (userOpen || autoOpen))
  const handleToggle = (): void => {
    if (autoOpen && !toggledAfterAuto) {
      setToggledCallId(block.callId)
      if (userOpen) toggleUserOpen()
      return
    }
    toggleUserOpen()
  }

  const previewText = useMemo(() => {
    if (opWords === '') return ''
    const target = connectionView?.label ?? appDisplayName
    return `${opWords} (${target})`
  }, [opWords, connectionView?.label, appDisplayName])

  const trailing = phase === 'preparing' ? undefined : (
    <span className={css.toolHeaderTrail}>
      <span className={css.toolHeaderSep} aria-hidden="true" />
      <span className={css.stateDot} data-tone={status.tone} aria-hidden="true" />
      <span>{status.text}</span>
    </span>
  )

  return (
    <div className={css.toolCard} data-tool="connector_call" data-state={slice.state}>
      <span className={css.visuallyHidden}>{status.text}</span>
      <DisclosureRow
        icon={<BrandAppMark name={appDisplayName} mark={appView?.mark} size={16} />}
        title={lineTitle}
        running={slice.state === 'preparing' || slice.state === 'running'}
        open={open}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={handleToggle}
        collapsedContent={trailing}
      >
        <div className={css.toolBody}>
          {slice.state === 'unknown' && (
            <ErrorBar>
              <span>{t('tool.unknown', { app: appDisplayName })}</span>
            </ErrorBar>
          )}
          {slice.state === 'error' && slice.errorText !== '' && (
            <ErrorBar>
              <span>{slice.errorText}</span>
            </ErrorBar>
          )}
          {slice.hasResultData && (!isMutation || resultView !== undefined) ? (
            <ResultBlock
              view={resultView}
              data={slice.resultData ?? null}
              accent={presentation?.accent}
              baseUrl={connectionView?.baseUrl}
              t={t}
            />
          ) : (slice.hasInput || isMutation) ? (
            <DraftBlock
              draft={draftView}
              input={slice.input}
              preview={previewText}
              accent={presentation?.accent}
              t={t}
            />
          ) : null}
          {inspect !== undefined && (
            <div>
              <Button size="xs" variant="secondary" onClick={inspect}>
                <IconInspectOutlineRegular />
                {t('tool.inspect')}
              </Button>
            </div>
          )}
        </div>
      </DisclosureRow>
    </div>
  )
}

interface RemoteDirectoryServiceLike {
  directory?(signal?: AbortSignal): Promise<DirectoryView | RemoteResult<DirectoryView>>
}

interface ToolViewSlotRegistryLike {
  inject(key: string, callback: () => () => void): () => void
  register(
    options: {
      readonly name: string
      readonly key: string
      readonly locale: string
      readonly inject: () => {
        readonly hooks: { readonly directory: ObservableSnapshot<DirectoryView | null> }
        readonly ensureDirectory: () => void
      }
    },
    component: (props: ConnectorToolRowProps) => ReactNode,
  ): () => void
}

function readIntegrationsRemote(ctx: Context): RemoteDirectoryServiceLike | undefined {
  const direct = kit.optionalService(ctx, 'remote.integrations')
  if (typeof direct === 'object' && direct !== null && 'directory' in direct) {
    return direct as RemoteDirectoryServiceLike
  }
  const container = kit.optionalService(ctx, 'remote')
  if (typeof container === 'object' && container !== null && 'integrations' in container) {
    const nested = (container as { readonly integrations?: unknown }).integrations
    if (typeof nested === 'object' && nested !== null && 'directory' in nested) {
      return nested as RemoteDirectoryServiceLike
    }
  }
  return undefined
}

/**
 * Cordis browser plugin registering the `connector_call` card into `tool.call.toolview` and caching
 * `ctx.remote.integrations.directory()` once while visible.
 */
export const connectorToolView = {
  name: 'connector-toolview',
  inject: ['slots', 'locale'],
  /**
   * Register locale copy, directory cache lifecycle, and the `connector_call` toolview.
   * @param ctx - browser plugin context.
   * @param options - `directory` shares reads with the other parts of the owning plugin.
   */
  apply(ctx: Context, options: { readonly directory?: SharedDirectory } = {}): void {
    const shared = options.directory ?? new SharedDirectory()
    ctx.effect(() => ctx.locale.register(APP_VIEWS_NS, { zh: appViewsZh, en: appViewsEn }), 'connector-toolview: locale')

    const directoryStore = createSnapshotStore<DirectoryView | null>(null)
    let inFlight: AbortController | null = null
    let settled = false
    let wantLoad = false
    let disposed = false

    const loadOnce = (): void => {
      if (disposed || settled || inFlight !== null) return
      const service = readIntegrationsRemote(ctx)
      if (service?.directory === undefined) return
      const controller = new AbortController()
      inFlight = controller
      const directory = service.directory.bind(service)
      // A scripted namespace may answer with the view itself.
      void shared.read(async () => {
        const answer = await directory()
        return 'ok' in answer ? answer : { ok: true, value: answer }
      }).then(
        (answer) => {
          if (controller.signal.aborted || disposed) return
          inFlight = null
          if (answer.ok) {
            settled = true
            directoryStore.set(answer.value)
          }
        },
        () => { if (inFlight === controller) inFlight = null },
      )
    }

    const ensureDirectory = (): void => {
      wantLoad = true
      loadOnce()
    }

    /** Read again after another window's change, showing the held view until the answer arrives. */
    const refreshCache = (): void => {
      inFlight?.abort()
      inFlight = null
      settled = false
      if (wantLoad) loadOnce()
    }

    const resetCache = (): void => {
      // The owner of shared reads invalidates them itself.
      if (options.directory === undefined) shared.invalidate()
      inFlight?.abort()
      inFlight = null
      settled = false
      directoryStore.set(null)
      if (wantLoad) loadOnce()
    }

    ctx.inject(['remote'], async (scope) => {
      const container = kit.optionalService(scope, 'remote') as {
        readonly integrations?: unknown
        readonly $mount?: (descriptor: unknown) => Promise<() => void>
      } | undefined
      if (container !== undefined && container.integrations === undefined && typeof container.$mount === 'function') {
        try {
          const unmount = await container.$mount(integrationsRemote)
          scope.effect(() => unmount, 'connector-toolview: mount integrations remote')
        } catch (_error: unknown) {
          // Non-wire test doubles (TestRemote) reject $mount and supply scripted namespaces instead.
        }
      }
      if (wantLoad) loadOnce()
    })

    ctx.inject(['remote.integrations'], () => { if (wantLoad) loadOnce() })

    ctx.effect(() => {
      const stopReset = ctx.on('connection/reset', resetCache)
      const stopChanges = shared.subscribe(refreshCache)
      return () => {
        disposed = true
        stopReset()
        stopChanges()
        inFlight?.abort()
        inFlight = null
      }
    }, 'connector-toolview: directory cache')

    const slots = kit.optionalService(ctx, 'slots') as ToolViewSlotRegistryLike | undefined
    slots?.inject('tool.call.toolview', () => slots.register({
      name: 'tool.call.toolview',
      key: 'connector_call',
      locale: APP_VIEWS_NS,
      inject: () => ({ hooks: { directory: directoryStore }, ensureDirectory }),
    }, ConnectorToolRow))
  },
}
