/** Common browser chrome; a presentation adapter attaches the page inside its content container. */
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { FormEvent, KeyboardEvent, ReactNode } from 'react'
import { ErrorBar,
  EmptyState, Button, Menu, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular,
  IconDownloadOutlineRegular, IconEllipsisOutlineRegular, IconLinkOutlineRegular, IconRefreshOutlineRegular,
  IconSparkleRegular, Tooltip, IconRightUpOutlineRegular, isComposingKey,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@moonweaveai/orsus-client-ui-slots'
import type { DesktopBrowserCommand } from '../../types.ts'
import type { BrowserInjected } from '../browser/BrowserController.ts'
import { emptyBrowserFrame } from '../browser/BrowserFrame.ts'
import { currentBrowserTarget } from '../browser/BrowserPersistence.ts'
import { downloadRow, type DesktopFeedState } from '../browser/desktop-feed.ts'
import type { BrowserStore } from '../browser/store.ts'
import css from './Browser.module.css'

const EMPTY_FRAME = emptyBrowserFrame()
const NO_FEED: DesktopFeedState = { downloads: [], questions: [], tabs: [], command: undefined }
const never = (): (() => void) => () => {}
const noFeed = (): DesktopFeedState => NO_FEED
const noAccess = (): boolean => false

/** Browser body props assembled by the tab seat. */
export type BrowserBodyProps = PropsRuntime<'sidebar.right.pane.tab'>
  & PropsStore<BrowserStore>
  & PropsLocale<'sidebarBrowser'>
  & InjectFace<BrowserInjected>

function useBrowserDraft(url: string | undefined, revision: number): readonly [string, (value: string) => void] {
  const [edit, setEdit] = useState<{ readonly revision: number; readonly value: string }>()
  return [edit?.revision === revision ? edit.value : url ?? '',
    (value) => { setEdit({ revision, value }) }]
}

/** The page key a keyboard event in the chrome stands for: Ctrl on Windows and Linux, Cmd on macOS. */
function chromeKey(event: KeyboardEvent): DesktopBrowserCommand | undefined {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || isComposingKey(event)) return undefined
  switch (event.code) {
    case 'KeyL': return event.shiftKey ? undefined : 'address'
    case 'KeyF': return event.shiftKey ? undefined : 'find'
    case 'KeyR': return 'reload'
    case 'Equal': case 'NumpadAdd': return 'zoom-in'
    case 'Minus': case 'NumpadSubtract': return 'zoom-out'
    case 'Digit0': case 'Numpad0': return event.shiftKey ? undefined : 'zoom-reset'
    default: return undefined
  }
}

/** Render provider-neutral navigation state and optional controls. */
export function BrowserBody(props: BrowserBodyProps): ReactNode {
  const { mount, loadUrl, restore, goBack, goForward, reload, stop, setZoom, canFind, find, recent, desktop,
    useBrowserState, useStore, useTabInfo, t, shareAccess } = props
  const { tab } = useTabInfo()
  useEffect(() => tab.actions.bindCommands({ refresh: () => { reload(tab.id) } }), [tab.actions, tab.id, reload])
  const saved = useStore(state => state.byTab[tab.id])
  const initial = useRef(saved)
  const initialUrl = useRef(tab.navigation.params?.url)
  const viewportId = useId()
  const [mountEpoch, setMountEpoch] = useState(0)
  const state = useBrowserState(tab.id)
  const frame = state?.frame ?? EMPTY_FRAME
  const restoreTarget = state === undefined ? currentBrowserTarget(initial.current) : state.restoreTarget
  const target = frame.target ?? restoreTarget
  const [draft, setDraft] = useBrowserDraft(target?.url ?? initialUrl.current, state?.addressRevision ?? 0)
  const feed = useSyncExternalStore(desktop?.subscribe ?? never, desktop?.getSnapshot ?? noFeed)
  const recentPages = useSyncExternalStore(recent.subscribe, recent.getSnapshot)
  const address = useRef<HTMLInputElement>(null)
  const usable = useSyncExternalStore(shareAccess?.subscribe ?? never, shareAccess?.getSnapshot ?? noAccess)
  // A new page is a moment to notice that the Agent or the browser setting changed.
  useEffect(() => { if (!frame.loading) shareAccess?.refresh() }, [frame.loading, shareAccess])

  useLayoutEffect(() => {
    const hide = mount({
      tabId: tab.id, signal: tab.signal, viewportId, applicationOrigin: window.location.origin,
      initial: initial.current, initialUrl: initialUrl.current,
      openTab: (url) => { tab.actions.openTab('browser', { params: { url }, revealIfOpened: false }) },
    })
    setMountEpoch(value => value + 1)
    return hide
  }, [mount, tab.id, tab.signal, tab.actions, viewportId, props.actions])

  // `undefined` keeps the find row closed.
  const [findText, setFindText] = useState<string>()
  const [menuOpen, setMenuOpen] = useState(false)
  const [downloadsOpen, setDownloadsOpen] = useState(false)
  const [submitAttempt, setSubmitAttempt] = useState(0)
  const findable = mountEpoch > 0 && canFind(tab.id) && target !== undefined
  const closeFind = (): void => { setFindText(undefined); find(tab.id, '', true) }
  const zoom = frame.zoom ?? 1

  const run = (command: DesktopBrowserCommand): void => {
    switch (command) {
      case 'address': address.current?.select(); return
      case 'find': if (findable) setFindText(text => text ?? ''); return
      case 'reload': reload(tab.id); return
      case 'back': goBack(tab.id); return
      case 'forward': goForward(tab.id); return
      case 'zoom-in': setZoom(tab.id, zoom * 1.1); return
      case 'zoom-out': setZoom(tab.id, zoom / 1.1); return
      case 'zoom-reset': setZoom(tab.id, 1); return
    }
  }
  const pressed = feed.command
  const handled = useRef(pressed?.sequence ?? 0)
  useEffect(() => {
    if (pressed === undefined || pressed.sequence <= handled.current) return
    handled.current = pressed.sequence
    if (pressed.lease === frame.guest) run(pressed.command)
  })

  const unknown = frame.address === 'unknown'
  const externalUrl = unknown ? undefined : target?.url
  const openOutside = (): void => { window.open(externalUrl, '_blank', 'noopener,noreferrer') }
  const failure = state?.addressFailure
  const error = frame.error
  const preview = frame.preview
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    setSubmitAttempt(value => value + 1)
    loadUrl(tab.id, draft)
  }
  const mine = frame.guest === undefined ? undefined : feed.tabs.find(row => row.lease === frame.guest)
  const shared = mine !== undefined
  const agentName = mine?.agent === undefined ? undefined : desktop?.agentName(mine.agent) ?? t('agent.unnamed')
  const questions = feed.questions.filter(question => question.lease === frame.guest)

  return (
    <div className={css.root} onKeyDown={(event) => {
      const command = chromeKey(event)
      if (command === undefined) return
      event.preventDefault()
      event.stopPropagation()
      run(command)
    }}>
      <form className={css.toolbar} onSubmit={submit}>
        <Button size="sm" className={css.tool} aria-label={t('back')} title={t('back')} disabled={!frame.canGoBack} onClick={() => { goBack(tab.id) }} icon={<IconChevronLeftOutlineRegular />} />
        <Button size="sm" className={css.tool} aria-label={t('forward')} title={t('forward')} disabled={!frame.canGoForward} onClick={() => { goForward(tab.id) }} icon={<IconChevronRightOutlineRegular />} />
        {frame.loading
          ? <Button size="sm" className={css.tool} aria-label={t('stop')} title={t('stop')} onClick={() => { stop(tab.id) }} icon={<IconCloseOutlineRegular />} />
          : <Tooltip label={t('reload')} shortcutKeys={tab.refreshShortcut?.keys} side="bottom" delayMs={500}>
            <Button size="sm" className={css.tool} aria-label={t('reload')} aria-keyshortcuts={tab.refreshShortcut?.aria} disabled={target === undefined || mountEpoch === 0} onClick={() => { reload(tab.id) }} icon={<IconRefreshOutlineRegular />} />
          </Tooltip>}
        <div className={css.addressBox}>
          <input
            ref={address}
            className={[css.address, unknown ? css.addressUnknown : ''].join(' ')}
            value={draft}
            aria-label={t('address.placeholder')}
            placeholder={t('address.placeholder')}
            spellCheck={false}
            onFocus={(event) => { event.currentTarget.select() }}
            onChange={(event) => { setDraft(event.currentTarget.value) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && isComposingKey(event)) event.preventDefault()
            }}
          />
          {unknown && <span className={css.addressChanged}>{t('address.changed')}</span>}
          <Button size="sm" type="submit" className={[css.tool, css.addressGo].join(' ')} aria-label={t('go')} title={t('go')} icon={<IconLinkOutlineRegular />} />
        </div>
        {frame.guest !== undefined && (usable || shared) && <Button size="sm" className={css.tool} aria-label={t(shared ? 'share.stop' : 'share.start')}
          title={t(shared ? 'share.stop' : 'share.start')} aria-pressed={shared} icon={<IconSparkleRegular />}
          onClick={() => { if (frame.guest !== undefined) desktop?.control({ type: 'share', lease: frame.guest, shared: !shared }) }} />}
        {feed.downloads.length > 0 && <Button size="sm" className={css.tool} aria-label={t('downloads')} title={t('downloads')}
          aria-pressed={downloadsOpen} onClick={() => { setDownloadsOpen(open => !open) }} icon={<IconDownloadOutlineRegular />} />}
        <Button size="sm" className={css.tool} aria-label={t('external')} title={t('external')} disabled={externalUrl === undefined}
          onClick={externalUrl === undefined ? undefined : openOutside} icon={<IconRightUpOutlineRegular size={14} />} />
        <Menu open={menuOpen} portal align="end" onClose={() => { setMenuOpen(false) }}
          anchor={<Button size="sm" className={css.tool} aria-label={t('more')} title={t('more')} aria-expanded={menuOpen}
            disabled={target === undefined} onClick={() => { setMenuOpen(open => !open) }} icon={<IconEllipsisOutlineRegular />} />}
          items={[
            { id: 'find', label: t('find'), disabled: !findable },
            { id: 'zoom-in', label: t('zoom.in') },
            { id: 'zoom-out', label: t('zoom.out') },
            { id: 'zoom-reset', label: t('zoom.reset', { percent: String(Math.round(zoom * 100)) }), disabled: zoom === 1 },
          ]}
          onSelect={(id) => { setMenuOpen(false); run(id as DesktopBrowserCommand) }} />
      </form>
      {findable && findText !== undefined && <div className={css.findRow}>
        <input
          className={css.address}
          autoFocus
          value={findText}
          aria-label={t('find')}
          placeholder={t('find')}
          onChange={(event) => { setFindText(event.currentTarget.value); find(tab.id, event.currentTarget.value, true) }}
          onKeyDown={(event) => {
            if (isComposingKey(event)) return
            if (event.key === 'Enter') { event.preventDefault(); find(tab.id, findText, !event.shiftKey) }
            else if (event.key === 'Escape') { event.preventDefault(); closeFind() }
          }}
        />
        {findText !== '' && frame.matches !== undefined && <span className={css.count}>{frame.matches.active}/{frame.matches.total}</span>}
        <Button size="sm" className={css.tool} aria-label={t('find.close')} title={t('find.close')} onClick={closeFind} icon={<IconCloseOutlineRegular />} />
      </div>}
      {mine !== undefined && <div className={css.bar} role="status">
        <span className={[css.dot, agentName === undefined ? '' : css.dotBusy].join(' ')} />
        <span className={css.barText}>{mine.takenOver ? t('share.takenOver')
          : agentName === undefined ? t('share.on') : t('share.working', { name: agentName })}</span>
        <Button size="xs" onClick={() => { desktop?.control({ type: 'take-over', lease: mine.lease, taken: !mine.takenOver }) }}>
          {t(mine.takenOver ? 'share.giveBack' : 'share.takeOver')}
        </Button>
      </div>}
      {preview?.reason === 'unchecked' && <div className={css.bar} role="status">
        <span className={css.barText}>{t('preview.unchecked')}</span>
        <Button size="xs" onClick={openOutside}>{t('external')}</Button>
      </div>}
      {questions.map(question => <div key={question.id} className={css.bar} role="alert">
        <span className={css.barText}>{t(`permission.${question.permission}`, { site: question.origin })}</span>
        <Button size="xs" onClick={() => { desktop?.control({ type: 'permission', id: question.id, allow: false }) }}>{t('permission.block')}</Button>
        <Button size="xs" variant="primary" onClick={() => { desktop?.control({ type: 'permission', id: question.id, allow: true }) }}>{t('permission.allow')}</Button>
      </div>)}
      {downloadsOpen && <ul className={css.downloads} aria-label={t('downloads')}>
        {feed.downloads.map((download) => {
          const row = downloadRow(download)
          return <li key={download.id} className={css.download}>
            <span className={css.barText}>{download.name}</span>
            <span className={css.count}>{download.state === 'progressing' && row.percent !== undefined
              ? `${String(row.percent)}%` : t(`download.${download.state}`)}</span>
            {row.cancellable && <Button size="xs" onClick={() => { desktop?.control({ type: 'cancel-download', id: download.id }) }}>{t('download.cancel')}</Button>}
            {row.revealable && <Button size="xs" onClick={() => { desktop?.control({ type: 'show-download', id: download.id }) }}>{t('download.show')}</Button>}
          </li>
        })}
      </ul>}
      {error !== undefined && <div className={css.failure} role="status">{error.code !== undefined && error.description !== undefined
        ? t('load.failed.detail', { code: String(error.code), description: error.description })
        : t('load.failed')}</div>}
      {failure !== undefined && <ErrorBar resetKey={submitAttempt}>{t(`error.${failure}`)}</ErrorBar>}
      <div className={css.content} aria-busy={frame.loading}>
        <div id={viewportId} className={css.viewport} aria-label={t('type.label')} />
        {preview !== undefined && preview.reason !== 'unchecked' && <article className={css.preview}>
          <p className={css.notice} role="status">{t(`preview.${preview.reason}`)}</p>
          <Button variant="primary" size="sm" onClick={openOutside}>{t('external')}</Button>
          {preview.title !== '' && <h2 className={css.previewTitle}>{preview.title}</h2>}
          {preview.description !== '' && <p className={css.notice}>{preview.description}</p>}
          {preview.text.map((line, index) => <p key={index}>{line}</p>)}
        </article>}
        {restoreTarget !== undefined && <section className={css.restore} aria-label={t('restore.previous')}>
          <p className={css.restoreLabel}>{t('restore.previous')}</p>
          <p className={css.restoreTitle}>{restoreTarget.title}</p>
          <p className={css.restoreUrl}>{restoreTarget.url}</p>
          <Button variant="primary" size="sm" disabled={mountEpoch === 0} onClick={() => { restore(tab.id) }}>
            {t('restore.action')}
          </Button>
        </section>}
        {restoreTarget === undefined && target === undefined && error === undefined && <div className={css.startPage}>
          <EmptyState compact centered illustration="computer" title={t('startTitle')} body={t('start')} />
          {recentPages.length > 0 && <section className={css.recent} aria-label={t('recent')}>
            <div className={css.recentHead}>
              <span>{t('recent')}</span>
              <Button size="xs" onClick={() => { recent.clear() }}>{t('recent.clear')}</Button>
            </div>
            {recentPages.map(page => <button key={page.url} type="button" className={css.recentRow}
              onClick={() => { loadUrl(tab.id, page.url) }}>
              <span className={css.barText}>{page.title}</span>
              <span className={css.count}>{new URL(page.url).host}</span>
            </button>)}
          </section>}
        </div>}
      </div>
      {unknown && <p className={css.limit}>{t('address.unknown')}</p>}
    </div>
  )
}
