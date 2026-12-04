/** One MCP app: loads its HTML document and runs it in the sandboxed iframe behind the message bridge. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { McpAppCallResult } from '../types.ts'
import { AppBridge } from './bridge.ts'
import type { McpAppEntry } from './node.ts'
import { appDocument, SANDBOX_TOKENS } from './sandbox.ts'
import type { NS } from './locales.ts'
import css from './McpApp.module.css'

/** Presentation bounds for the app frame height, in CSS pixels. */
const DEFAULT_FRAME_HEIGHT = 320
const MIN_FRAME_HEIGHT = 80
const MAX_FRAME_HEIGHT = 1000

/** Document loading and tool forwarding supplied by the plugin for one Session. */
export interface McpAppActions {
  /**
   * Read the app's HTML document.
   * @param entry - recorded app.
   * @param signal - aborted when the card unmounts.
   * @returns the complete HTML document.
   */
  load(entry: McpAppEntry, signal: AbortSignal): Promise<string>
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

type Phase = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ready'; html: string }

/**
 * Render one app in a sandboxed iframe.
 * @param props - recorded app, host actions, and localized copy.
 * @returns the app card.
 */
export function McpApp({ entry, actions, t }: { entry: McpAppEntry; actions: McpAppActions } & PropsLocale<typeof NS>) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [height, setHeight] = useState(DEFAULT_FRAME_HEIGHT)
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    setPhase({ kind: 'loading' })
    actions.load(entry, controller.signal).then(
      (html) => { if (!controller.signal.aborted) setPhase({ kind: 'ready', html }) },
      () => { if (!controller.signal.aborted) setPhase({ kind: 'failed' }) },
    )
    return () => { controller.abort() }
  }, [actions, entry, attempt])
  const html = phase.kind === 'ready' ? phase.html : undefined
  useLayoutEffect(() => {
    if (html === undefined) return undefined
    const bridge = new AppBridge({
      listener: window,
      frame: () => frame.current?.contentWindow,
      hostInfo: { name: 'cantilune', version: '1' },
      callTool: (name, args, signal) => actions.callTool(entry, name, args, signal),
      toolResult: () => entry.resultText === undefined ? [] : [{ type: 'text', text: entry.resultText }],
      resize: (value) => { setHeight(Math.min(MAX_FRAME_HEIGHT, Math.max(MIN_FRAME_HEIGHT, Math.ceil(value)))) },
    })
    return () => { bridge.dispose() }
  }, [html, actions, entry])
  return <div className={css.root} data-mcp-app={entry.uri}>
    <div className={css.title}>{t('title', { server: entry.server })}</div>
    {phase.kind === 'loading' && <div className={css.status} role="status">{t('loading')}</div>}
    {phase.kind === 'failed' && <div className={css.status} role="alert">
      <span>{t('loadFailed')}</span>
      <Button size="sm" onClick={() => { setAttempt(value => value + 1) }}>{t('retry')}</Button>
    </div>}
    {html !== undefined && <iframe
      ref={frame}
      className={css.frame}
      title={t('frameTitle', { server: entry.server })}
      sandbox={SANDBOX_TOKENS.join(' ')}
      referrerPolicy="no-referrer"
      srcDoc={appDocument(html)}
      style={{ height }}
    />}
  </div>
}
