/** One MCP app: loads its HTML document and runs it in the sandboxed iframe behind the message bridge. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@moonweaveai/cantilune-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/cantilune-client-ui-slots'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { McpAppCallResult, McpAppResourceView } from '../types.ts'
import { AppBridge } from './bridge.ts'
import type { McpAppEntry } from './node.ts'
import { appDocument, SANDBOX_TOKENS } from './sandbox.ts'
import type { NS } from './locales.ts'
import css from './McpApp.module.css'

/** Document loading and tool forwarding supplied by the plugin for one Session. */
export interface McpAppActions {
  /**
   * Read the app's HTML document.
   * @param entry - recorded app.
   * @param signal - aborted when the card unmounts.
   * @returns the complete HTML document with the Host's frame bounds and version.
   */
  load(entry: McpAppEntry, signal: AbortSignal): Promise<McpAppResourceView>
  /**
   * Run one tool for the app.
   * @param entry - recorded app.
   * @param name - tool name the app requested.
   * @param args - JSON arguments from the app.
   * @param signal - aborted when the card unmounts.
   * @returns the typed host outcome.
   */
  callTool(entry: McpAppEntry, name: string, args: Record<string, JsonValue>, signal: AbortSignal): Promise<McpAppCallResult>
}

type Phase = { kind: 'loading' } | { kind: 'failed' } | { kind: 'navigated' } | ({ kind: 'ready' } & McpAppResourceView)

/**
 * Render one app in a sandboxed iframe.
 * @param props - recorded app, host actions, and localized copy.
 * @returns the app card.
 */
export function McpApp({ entry, actions, t }: { entry: McpAppEntry; actions: McpAppActions } & PropsLocale<typeof NS>) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [requestedHeight, setRequestedHeight] = useState<number | undefined>(undefined)
  const frame = useRef<HTMLIFrameElement>(null)
  const loads = useRef(0)
  useEffect(() => {
    const controller = new AbortController()
    setPhase({ kind: 'loading' })
    actions.load(entry, controller.signal).then(
      (view) => {
        if (controller.signal.aborted) return
        loads.current = 0
        setRequestedHeight(undefined)
        setPhase({ kind: 'ready', ...view })
      },
      () => { if (!controller.signal.aborted) setPhase({ kind: 'failed' }) },
    )
    return () => { controller.abort() }
  }, [actions, entry, attempt])
  const ready = phase.kind === 'ready' ? phase : undefined
  const html = ready?.html
  const hostVersion = ready?.hostVersion
  useLayoutEffect(() => {
    if (html === undefined || hostVersion === undefined) return undefined
    const bridge = new AppBridge({
      listener: window,
      frame: () => frame.current?.contentWindow,
      hostInfo: { name: 'cantilune', version: hostVersion },
      callTool: (name, args, signal) => actions.callTool(entry, name, args, signal),
      toolResult: () => entry.resultText === undefined ? [] : [{ type: 'text', text: entry.resultText }],
      resize: setRequestedHeight,
    })
    return () => { bridge.dispose() }
  }, [html, hostVersion, actions, entry])
  const bounds = ready?.frame
  const wanted = Math.ceil(requestedHeight ?? bounds?.initialHeight ?? 0)
  const height = bounds === undefined ? 0 : Math.min(bounds.maxHeight, Math.max(bounds.minHeight, wanted))
  return <div className={css.root} data-mcp-app={entry.uri}>
    <div className={css.title}>{t('title', { server: entry.server })}</div>
    {phase.kind === 'loading' && <div className={css.status} role="status">{t('loading')}</div>}
    {(phase.kind === 'failed' || phase.kind === 'navigated') && <div className={css.status} role="alert">
      <span>{t(phase.kind === 'failed' ? 'loadFailed' : 'navigated')}</span>
      <Button size="sm" onClick={() => { setAttempt(value => value + 1) }}>{t('retry')}</Button>
    </div>}
    {ready !== undefined && html !== undefined && <iframe
      ref={frame}
      className={css.frame}
      title={t('frameTitle', { server: entry.server })}
      sandbox={SANDBOX_TOKENS.join(' ')}
      referrerPolicy="no-referrer"
      srcDoc={appDocument(html)}
      onLoad={() => {
        // The app document loads once; a later load means the frame navigated away, so the channel is no longer the app's.
        loads.current += 1
        if (loads.current > 1) setPhase({ kind: 'navigated' })
      }}
      style={{ height }}
    />}
  </div>
}
