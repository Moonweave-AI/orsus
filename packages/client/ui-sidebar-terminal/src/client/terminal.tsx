/** Sidebar terminal screen and connection recovery. */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Terminal, type ILinkProvider } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { ErrorBar,
  Button, IconPlusOutlineRegular, EmptyState,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { TerminalViewState, TerminalView } from '@moonweaveai/orsus-api-terminal-controller/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { ThemeSnapshot } from '@moonweaveai/orsus-client-ui-theme/client'
import type { TerminalBodyInjected } from './face.ts'
import type {} from './locales.ts'
import '@xterm/xterm/css/xterm.css'
import css from './terminal.module.css'
import { TerminalBar } from './TerminalBar.tsx'
import { TerminalTheme } from './terminal-theme.ts'
import { observeTerminalCursor } from './terminal-cursor.ts'

// A plain click opens the address in the built-in browser; Ctrl or Cmd click opens it outside.
function webLinkProvider(xterm: Terminal): ILinkProvider {
  return {
    provideLinks(line, callback) {
      const text = xterm.buffer.active.getLine(line - 1)?.translateToString(true) ?? ''
      // Full-width punctuation ends an address written inside Chinese text.
      callback([...text.matchAll(/https?:\/\/[^\s"'<>`\u3001-\u303f\uff01-\uff0f\uff1a-\uff20]+/gu)].map((match) => {
        const url = match[0].replace(/[.,;:!?)\]}]+$/u, '')
        return {
          text: url,
          range: { start: { x: match.index + 1, y: line }, end: { x: match.index + url.length, y: line } },
          activate: (event: MouseEvent) => {
            const request = new CustomEvent('orsus:open-link', { detail: { url }, cancelable: true })
            // The built-in browser cancels the event when it takes the address.
            if (event.ctrlKey || event.metaKey || window.dispatchEvent(request)) window.open(url, '_blank', 'noopener,noreferrer')
          },
        }
      }))
    },
  }
}

/** Standard sidebar owner share plus terminal model and localized copy. */
export type TerminalBodyProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'sidebarTerminal'> & InjectFace<TerminalBodyInjected>

/**
 * Render the retained terminal with the application theme.
 * @param props - sidebar occurrence, model lookup and translated copy.
 * @returns the terminal screen and any pending or exceptional state.
 */
export function TerminalBody({
  glyph, sessionId, useTabInfo, useTerminal, useTheme, useOpenTabs, focusTerminal, view, t,
}: TerminalBodyProps & { readonly glyph?: ReactNode }): ReactNode {
  const { tab } = useTabInfo()
  const theme = useTheme(value => value)
  const model = view(tab.id)
  const state = useTerminal(tab.id)
  useEffect(() => model.mount(), [model])
  if (state === undefined) return null
  const newTerminal = <Button variant="primary" size={state.issue === 'missingTerminal' ? 'md' : 'sm'}
    icon={<span className={css.actionIcon} aria-hidden="true"><IconPlusOutlineRegular /></span>}
    // In the tab's own window, replacing the tab would close the window.
    onClick={() => { tab.actions.openTab('terminal', tab.detached ? {} : { replaceTab: true }) }}>
    {t('new')}
  </Button>
  if (state.issue === 'missingTerminal') return <section className={css.root} data-sidebar-terminal>
    <div role="alert">
      <EmptyState compact centered illustration="offline" title={t('missingTerminalTitle')} body={t('missingTerminal')} action={newTerminal} />
    </div>
  </section>
  const lost = state.info?.lost === true
  const error = state.phase === 'disconnected' || (lost && state.issue === undefined && state.error === undefined) ? undefined : state.issue === undefined ? state.error ?? state.info?.error : t(state.issue)
  let status: string | undefined
  if (state.phase === 'idle' || state.phase === 'loading') status = t('loading')
  else if (state.phase === 'creating' || state.phase === 'connecting' || state.phase === 'disconnected') status = t(state.phase)
  else if (state.info?.state === 'exited') status = t('exited', { code: String(state.info.exitCode ?? '—') })
  else if (state.info?.state === 'failed') status = t(lost ? 'lost' : 'unavailable')
  else if (state.phase === 'closed') status = t('closed')
  const ended = state.info?.state === 'exited' || state.info?.state === 'failed' || state.phase === 'closed'
  const retry = !ended && (state.phase === 'failed' || state.phase === 'disconnected')
  const readOnly = state.phase === 'connected' && state.info?.state === 'running' && !state.writable
  return (
    <section className={css.root} data-sidebar-terminal>
      {(status !== undefined || retry || readOnly) && <div className={css.status} role="status">
        {status}
        {readOnly && <>{t('readonly')} <Button variant="secondary" size="sm" onClick={() => { model.connect() }}>{t('control')}</Button></>}
        {retry && (state.info === undefined
          ? <Button variant="secondary" size="sm" onClick={() => { void model.refresh() }}>{t(state.phase === 'disconnected' ? 'reconnect' : 'retry')}</Button>
          : <Button variant="secondary" size="sm" onClick={() => { model.connect() }}>{t('reconnect')}</Button>)}
        {ended && newTerminal}
      </div>}
      {state.info !== undefined && <TerminalScreen state={state} model={model} visible={tab.visible} detached={tab.detached} label={t('title')} theme={theme} />}
      {error !== undefined && <ErrorBar>{t('failed', { message: error })}</ErrorBar>}
      {/* The switcher moves the panel's selection, which a tab's own window does not follow. */}
      {!tab.detached && <TerminalBar sessionId={sessionId} current={tab.id} glyph={glyph}
        useOpenTabs={useOpenTabs} useTerminal={useTerminal} focusTerminal={focusTerminal} t={t} />}
    </section>
  )
}

/* oxlint-disable typescript/no-non-null-assertion -- React sets the DOM ref, then these effects initialize and use the emulator. */
function TerminalScreen({ state, model, visible, detached, label, theme }: {
  state: TerminalViewState
  model: TerminalView
  visible: boolean
  /** Whether the screen's element is in the tab's own window. */
  detached: boolean
  label: string
  theme: ThemeSnapshot
}): ReactNode {
  const element = useRef<HTMLDivElement>(null)
  const terminal = useRef<Terminal>()
  const fit = useRef<FitAddon>()
  const colors = useRef<TerminalTheme>()
  const lastRevision = useRef(0)
  const fontFamily = terminalFontFamily(theme.fontFamilies.terminal)
  const fontSize = theme.fontSizes.terminal
  const current = useRef({ state, visible, fontFamily, fontSize })
  current.current = { state, visible, fontFamily, fontSize }

  useLayoutEffect(() => {
    const node = element.current!
    const xterm = new Terminal({
      minimumContrastRatio: 4.5, cursorBlink: true, fontSize: current.current.fontSize, fontFamily: current.current.fontFamily,
      scrollback: current.current.state.environment?.scrollback ?? 0, lineHeight: LINE_HEIGHT,
    })
    const addon = new FitAddon()
    xterm.loadAddon(addon)
    xterm.open(node)
    const links = xterm.registerLinkProvider(webLinkProvider(xterm))
    const palette = new TerminalTheme(xterm)
    colors.current = palette
    const cursor = observeTerminalCursor(xterm, node, () => palette.cursor)
    xterm.textarea?.setAttribute('aria-label', label)
    terminal.current = xterm
    fit.current = addon
    lastRevision.current = 0
    const input = xterm.onData((data) => { model.write(data) })
    return () => {
      input.dispose()
      links.dispose()
      cursor.dispose()
      palette.dispose()
      xterm.dispose()
      terminal.current = undefined
      fit.current = undefined
    }
  }, [model])

  // Runs again when the element moves to another window: xterm adopts that window on a repeated open, and the
  // window's own observer keeps reporting sizes while the application's window is hidden.
  useLayoutEffect(() => {
    const node = element.current!
    const xterm = terminal.current!
    xterm.open(node)
    const measure = (): void => {
      if (!current.current.visible || !current.current.state.writable || node.clientWidth === 0 || node.clientHeight === 0) return
      fitScreen(xterm, fit.current!, current.current.state, model)
    }
    const Observer = node.ownerDocument.defaultView?.ResizeObserver ?? ResizeObserver
    const observer = new Observer(measure)
    observer.observe(node)
    // A second window copies the application's theme attributes and style sheets after the application applied them,
    // which can be after the theme change was rendered here, so the screen also follows its own document.
    const follow = detached ? new MutationObserver(() => { paint(colors.current!, node) }) : undefined
    const { documentElement, body, head } = node.ownerDocument
    follow?.observe(documentElement, { attributes: true })
    follow?.observe(body, { attributes: true })
    follow?.observe(head, { childList: true, subtree: true, characterData: true })
    return () => { observer.disconnect(); follow?.disconnect() }
  }, [model, detached])

  useLayoutEffect(() => {
    paint(colors.current!, element.current!)
  }, [theme, model])

  useLayoutEffect(() => {
    const xterm = terminal.current!
    if (xterm.options.fontFamily === fontFamily && xterm.options.fontSize === fontSize) return
    // xterm remeasures cells on option change; refit so the Host grid follows the new cell size.
    xterm.options.fontFamily = fontFamily
    xterm.options.fontSize = fontSize
    const { state: live, visible: shown } = current.current
    if (shown && live.writable && element.current!.clientWidth && element.current!.clientHeight) {
      fitScreen(xterm, fit.current!, live, model)
    }
  }, [fontFamily, fontSize, model])

  useLayoutEffect(() => {
    const xterm = terminal.current!
    const render = state.render
    if (render === undefined || render.revision <= lastRevision.current) return
    lastRevision.current = render.revision
    if (render.frame.type === 'snapshot') {
      xterm.reset()
      xterm.resize(render.frame.info.cols, render.frame.info.rows)
    }
    xterm.write(render.frame.type === 'snapshot' ? render.frame.screen : render.frame.data, () => { model.acknowledge(render.revision) })
  }, [state.render, model])

  useLayoutEffect(() => {
    const xterm = terminal.current!
    xterm.options.disableStdin = !state.writable
    if (visible && state.writable && element.current?.clientWidth && element.current.clientHeight) {
      fitScreen(xterm, fit.current!, state, model)
    } else if (state.info !== undefined && !state.writable) xterm.resize(state.info.cols, state.info.rows)
  }, [visible, state.writable, state.info?.cols, state.info?.rows, model])
  useEffect(() => {
    terminal.current!.textarea?.setAttribute('aria-label', label)
  }, [label])
  useEffect(() => { if (visible && state.writable) terminal.current!.focus() }, [visible, state.writable])
  return <div className={css.screen} ref={element} />
}
/* oxlint-enable typescript/no-non-null-assertion */

/** Give the emulator the colors its screen element resolves to. */
function paint(palette: TerminalTheme, node: HTMLElement): void {
  const style = getComputedStyle(node)
  palette.update(style.backgroundColor, style.color)
}

/** Row height relative to the font's own, matching the panel's other monospace blocks. */
const LINE_HEIGHT = 1.4

/** Built-in terminal stack placed after the user's normalized list. */
const TERMINAL_FONT_STACK = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

function terminalFontFamily(list: string): string {
  return list === '' ? TERMINAL_FONT_STACK : `${list}, ${TERMINAL_FONT_STACK}`
}

function fitScreen(xterm: Terminal, fit: FitAddon, state: TerminalViewState, model: TerminalView): void {
  const dimensions = fit.proposeDimensions()
  const environment = state.environment
  if (dimensions === undefined || environment === undefined) return
  const cols = Math.min(dimensions.cols, environment.maxCols)
  const rows = Math.min(dimensions.rows, environment.maxRows)
  if (cols < 2 || rows < 1) return
  xterm.resize(cols, rows)
  model.resize(cols, rows)
}
