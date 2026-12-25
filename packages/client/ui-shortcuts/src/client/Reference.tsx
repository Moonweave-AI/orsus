/** Searchable editable shortcut reference, shown as a dialog and as a Settings page. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Button, EmptyState, IconCloseOutlineRegular, IconRefreshOutlineRegular, Modal, ShortcutKeys, Toast, focusWithoutRing,
  isBehindModal, rankByName, IconSearchOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { ObservableSnapshot, PropsStore } from '@moonweaveai/orsus-client-store'
import type { ShortcutBinding, ShortcutCatalogEntry, ShortcutCommandId, ShortcutPlatform, Shortcuts } from '@moonweaveai/orsus-client-shortcuts/client'
import { ShortcutEditor } from './Editor.tsx'
import { ShortcutIcon } from './Icons.tsx'
import { shortcutFailure, shortcutReadFailure } from './feedback.ts'
import type { createShortcutsStore } from './store.ts'
import css from './Reference.module.css'

/** Catalog and device labels delivered through renderer-bound hooks. */
export interface ReferenceInjected {
  platform: ShortcutPlatform
  runtime: Shortcuts['runtime']
  edit: Shortcuts['edit']
  recording: Shortcuts['recording']
  describeBinding: Shortcuts['describeBinding']
  hooks: { catalog: ObservableSnapshot<readonly ShortcutCatalogEntry[]>; config: Shortcuts['config']; fixedCatalog: Shortcuts['fixedCatalog'] }
}
type Store = PropsStore<ReturnType<typeof createShortcutsStore>>
type Locale = PropsLocale<'shortcuts'>

/** Core reference positions are independent of labels and plugin registration order. */
const coreActionOrder = new Map<string, number>([
  'shortcuts.open',
  'session.new',
  'sidebar.left.toggle',
  'session.search',
  'assistant.open',
  'workspace.add',
  'session.rename',
  'session.fork',
  'session.archive',
  'settings.open',
  'fontSize.increase',
  'fontSize.decrease',
  'workspace.openLocal',
  'sidebar.right.toggle',
  'workspace.files',
  'browser.new',
  'terminal.new',
  'pane.split',
  'pane.fullscreen.toggle',
  'page.refresh',
  'page.close',
  // Message input: new line, send and stop, then the other fixed input actions.
  'fixed.newline',
  'fixed.send',
  'response.stop',
].map((id, index) => [id, index]))

const editableNavigation = new Set([
  'sidebar.left.toggle', 'session.search', 'assistant.open', 'workspace.files',
])
/** The settings page lists only these under General; unclassified commands go to Window and tools. */
const generalActions = new Set(['shortcuts.open', 'settings.open'])
const windowActions = new Set([
  'workspace.add', 'workspace.openLocal', 'browser.new', 'terminal.new',
  'pane.split', 'pane.fullscreen.toggle', 'page.refresh', 'page.close',
])

const embeddedGroups = ['general', 'navigation', 'input', 'jump', 'session', 'window', 'menus', 'approval'] as const
const dialogGroups = ['application', 'input', 'menus', 'approval'] as const

/**
 * Render core actions in product order, then other commands by ID within each group. Search relevance takes precedence.
 * @param props - root store, effective catalog, and localized copy.
 * @returns the single reference dialog when open.
 */
export function ShortcutReference({
  useStore, actions, useCatalog, useConfig, useFixedCatalog, platform, runtime, edit, recording, describeBinding, t,
  embedded = false, fullPage = false,
}:
  Store & Locale & InjectFace<ReferenceInjected> & { embedded?: boolean; fullPage?: boolean }) {
  const { open: modalOpen, query, focusRequest } = useStore(state => state)
  const open = embedded || modalOpen
  const catalog = useCatalog(value => value)
  const config = useConfig(value => value)
  const fixedCatalog = useFixedCatalog(value => value)
  const [target, setTarget] = useState<ShortcutCatalogEntry | null>(null)
  const [resetRevision, setResetRevision] = useState<typeof config.revision | null>(null)
  const [ioMode, setIoMode] = useState<'export' | 'import' | null>(null)
  const [ioText, setIoText] = useState('')
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<{ text: string; error: boolean; seq: number } | null>(null)
  const mounted = useRef(true)
  const search = useRef<HTMLInputElement>(null)
  const recordButtonRefs = useRef(new Map<string, HTMLButtonElement>())
  const pendingRecordFocus = useRef<ShortcutCommandId | null>(null)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const dismissToast = useCallback(() => { setToast(null) }, [])
  const notify = useCallback((text: string, error = false): void => {
    setToast((previous) => {
      if (error && previous?.error && previous.text === text) return previous
      return { text, error, seq: (previous?.seq ?? 0) + 1 }
    })
  }, [])
  useEffect(() => {
    if (open && config.status === 'unreadable') notify(shortcutReadFailure(config, runtime, t), true)
  }, [open, config, runtime, notify, t])
  const closeEditor = (): void => {
    const closingId = embedded ? target?.id ?? null : null
    pendingRecordFocus.current = closingId
    setTarget(null)
    if (closingId !== null) return
    const dialog = search.current?.closest<HTMLElement>('[role="dialog"]')
    /* v8 ignore next -- Editor callbacks run while its reference dialog and search input are mounted. */
    if (dialog != null) focusWithoutRing(dialog, { preventScroll: true })
    else search.current?.focus()
  }
  useLayoutEffect(() => {
    if (!embedded) {
      pendingRecordFocus.current = null
      return
    }
    if (target !== null || pendingRecordFocus.current === null) return
    const id = pendingRecordFocus.current
    pendingRecordFocus.current = null
    const button = recordButtonRefs.current.get(id)
    if (button != null && !button.disabled) {
      focusWithoutRing(button, { preventScroll: true })
      return
    }
    const dialog = search.current?.closest<HTMLElement>('[role="dialog"]')
    /* v8 ignore next -- Embedded callbacks run while the host dialog or search input is mounted. */
    if (dialog != null) focusWithoutRing(dialog, { preventScroll: true })
    else search.current?.focus()
  }, [embedded, target])
  const closeReference = (): void => {
    if (busy) return
    /* v8 ignore next -- The confirmation modal blocks the reference's close control. */
    if (resetRevision !== null) setResetRevision(null)
    else if (target !== null) closeEditor()
    else actions.close()
  }
  useEffect(() => { if (!open) setResetRevision(null) }, [open])
  const persist: typeof edit = async (...args) => {
    setBusy(true)
    const result = await edit(...args)
    if (mounted.current) setBusy(false)
    return result
  }
  const resetAll = async (): Promise<void> => {
    /* v8 ignore next -- The reset control is accessible only while its confirmation is open. */
    if (resetRevision === null) return
    const result = await persist({ type: 'reset-all' }, resetRevision)
    if (!mounted.current) return
    if (result.status === 'saved' || result.status === 'stale') setResetRevision(null)
    notify(result.status === 'saved' ? t('reset-saved')
      : result.status === 'write-failed' ? t('reset-failed') : shortcutFailure(result, catalog, t, runtime), result.status !== 'saved')
  }
  const editorProps = { useCatalog, useConfig, useFixedCatalog, platform, runtime, edit: persist, recording, describeBinding, t,
    onClose: closeEditor,
    onSaved: () => { notify(t('saved')); closeEditor() },
    onError: (message: string) => { notify(message, true) } }
  useLayoutEffect(() => {
    const input = search.current
    if (!embedded && open && input !== null && !isBehindModal(input)) focusWithoutRing(input)
  }, [embedded, open, focusRequest])
  const entries = [
    ...catalog.map(row => ({
      ...row,
      names: [...row.aliases, row.keys.filter(key => key !== '+').join('+'), row.keys.filter(key => key !== '+').join(''), row.aria ?? '', row.aria?.replace('Meta', 'Cmd') ?? ''],
      group: !embedded ? 'application' as const
        : editableNavigation.has(row.id) ? 'navigation' as const
          : row.id.startsWith('session.') ? 'session' as const
            : windowActions.has(row.id) || !generalActions.has(row.id) ? 'window' as const
              : 'general' as const,
    })),
    // The settings page has no application section; its fixed application sequences are menu navigation.
    ...fixedCatalog.map(row => ({ ...row, names: [row.id, row.keys.join(' ')],
      group: !embedded || row.group !== 'application' ? row.group
        : row.id.startsWith('sidebar.jump.') || row.id === 'settings.jump' ? 'jump' as const : 'menus' as const })),
  ].sort((left, right) => (coreActionOrder.get(left.id) ?? coreActionOrder.size) - (coreActionOrder.get(right.id) ?? coreActionOrder.size)
    || Number(left.id > right.id) - Number(left.id < right.id))
  const ranked = rankByName(entries.flatMap(row => row.names.map(name => ({ name, label: row.label, row }))), query.trim())
  const matches = [...new Set(ranked.map(match => match.row))]
  const profileKey = `${runtime}:${platform}` as const
  const profileOverrides = config.document.profiles[profileKey] ?? {}
  const modifiedCount = Object.keys(profileOverrides).length
  const knownIds = new Set<string>(catalog.map(row => row.id))
  const parsedImport = (() => {
    if (ioMode !== 'import' || ioText.trim() === '') return null
    try {
      const raw: unknown = JSON.parse(ioText)
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const entries: [string, unknown][] = Object.entries(raw)
      const valid: [ShortcutCommandId, ShortcutBinding | null][] = []
      const unknown: string[] = []
      for (const [id, value] of entries) {
        if (!knownIds.has(id)) {
          unknown.push(id)
          continue
        }
        if (value === null || (typeof value === 'object' && 'code' in value && typeof value.code === 'string' && 'modifiers' in value && Array.isArray(value.modifiers))) {
          valid.push([id as ShortcutCommandId, value as ShortcutBinding | null])
        }
      }
      return { valid, unknown }
    } catch (_error) {
      // Invalid JSON is surfaced inline to the user.
      return null
    }
  })()
  const applyImport = async (): Promise<void> => {
    if (parsedImport === null || parsedImport.valid.length === 0) return
    let revision = config.revision
    for (const [id, binding] of parsedImport.valid) {
      const result = await persist(binding === null ? { type: 'reset', id } : { type: 'set', id, binding }, revision)
      if (!mounted.current) return
      if (result.status !== 'saved') {
        notify(shortcutFailure(result, catalog, t, runtime), true)
        return
      }
      revision = result.snapshot.revision
    }
    setIoMode(null)
    notify(parsedImport.unknown.length > 0
      ? t('io-imported-skipped', { count: parsedImport.unknown.length })
      : t('io-imported'))
  }
  useLayoutEffect(() => {
    const input = search.current
    if (open && resetRevision === null && modifiedCount === 0 && document.activeElement === document.body && input !== null) {
      focusWithoutRing(input)
    }
  }, [open, resetRevision, modifiedCount])
  const resetButton = <Button size="sm" className={css.resetAll} disabled={busy || config.status !== 'ready' || modifiedCount === 0}
    onClick={(event) => { event.currentTarget.focus(); setTarget(null); setResetRevision(config.revision) }}>
    <IconRefreshOutlineRegular size={12} />{t('reset-all')}
  </Button>
  const content = <div className={css.contents} onPointerDownCapture={(event) => {
    if (target === null || busy || !(event.target instanceof Element) || event.target.closest('button, input, a, [contenteditable]:not([contenteditable="false"]), [role="group"]') !== null) return
    event.preventDefault()
    closeEditor()
  }}>
    {!embedded && <header className={css.header}>
      <h2 className={css.title}>{t('title')}</h2>
      <Button size="sm" className={css.close} aria-label={t('close')} disabled={busy} onClick={closeReference}>
        <IconCloseOutlineRegular size={14} />
      </Button>
    </header>}
    {embedded && !fullPage && <p className={css.recordHelp}>{t('page-record-help')}</p>}
    <div className={css.searchRow}>
      <div className={css.searchField} role="search" aria-label={t('search')}>
        <IconSearchOutlineRegular className={css.searchIcon} size={14} />
        <input ref={search} data-modal-autofocus className={css.search} type="search" aria-label={t('search')}
          placeholder={t('search')} value={query} onChange={(event) => { actions.search(event.target.value) }} />
        {query !== '' && <Button size="xs" className={css.clearSearch} aria-label={t('clear-search')}
          onClick={() => { actions.search(''); search.current?.focus() }}><IconCloseOutlineRegular size={12} /></Button>}
      </div>
      {embedded && (
        <div className={css.ioActions} data-shortcuts-io="">
          <Button size="sm" variant="ghost" disabled={busy || config.status !== 'ready'} onClick={() => {
            setIoText(JSON.stringify(profileOverrides, null, 2))
            setIoMode('export')
          }}>{t('export-action')}</Button>
          <Button size="sm" variant="ghost" disabled={busy || config.status !== 'ready'} onClick={() => {
            setIoText('')
            setIoMode('import')
          }}>{t('import-action')}</Button>
          {resetButton}
        </div>
      )}
    </div>
    <div className={css.list} aria-busy={config.status === 'loading'}>
      {(embedded ? embeddedGroups : dialogGroups).map((group) => {
        const rows = matches.filter(row => row.group === group)
        if (rows.length === 0) return null
        return <section key={group} aria-label={t(group)}>
          {group !== 'application' && <h2 className={css.group}>{t(group)}</h2>}
          <ul className={css.rows}>{rows.map(row => <li key={row.id} className={css.row}>
            {!embedded && 'modified' in row && target?.id !== row.id && <button type="button" className={css.rowButton}
              aria-label={t('edit-label', { command: row.label })} disabled={busy || config.status !== 'ready'}
              onClick={() => { setTarget(row) }} />}
            <span className={css.commandLabel}>{row.label}</span>
            <span className={css.binding}>
              {'modified' in row
                ? target?.id === row.id
                  ? <ShortcutEditor key={row.id} target={row} {...editorProps} />
                  : <>
                    {!embedded && <span className={css.rowActions}><ShortcutIcon kind="edit" /></span>}
                    {row.keys.length === 0 ? <span className={css.unbound}>{t('unbound')}</span> : <ShortcutKeys keys={row.keys} className={css.keyBadge} />}
                    {embedded && <Button
                      variant="ghost" size="sm"
                      ref={(element) => {
                        if (element === null) recordButtonRefs.current.delete(row.id)
                        else recordButtonRefs.current.set(row.id, element)
                      }}
                      className={css.recordButton}
                      aria-label={t('edit-label', { command: row.label })} disabled={busy || config.status !== 'ready'}
                      onClick={() => { setTarget(row) }}>{t('record-action')}</Button>}
                  </>
                : <ShortcutKeys keys={row.keys} className={css.fixedKeyBadge} />}
            </span>
          </li>)}</ul>
        </section>
      })}
      {matches.length === 0 && <div role="status">
        <EmptyState compact illustration="search-none" title={t('empty')} body={t('emptyBody')} action={
          <Button size="sm" variant="primary" onClick={() => { actions.search(''); search.current?.focus() }}>{t('clear-search')}</Button>
        } />
      </div>}
    </div>
    {(!embedded || modifiedCount > 0) && <footer className={css.footer}>
      {!embedded && resetButton}
      {modifiedCount > 0 && <span className={css.modifiedCount}>{t('modified-count', { count: modifiedCount })}</span>}
    </footer>}
  </div>
  return <>
    {embedded ? <div className={css.page}>{content}</div> :
      <Modal open={open} onClose={closeReference} title={t('title')} headless shortcutModal="shortcuts" className={css.dialog as string}>{content}</Modal>}
    <Modal open={open && resetRevision !== null} title={t('reset-title')} description={t('reset-description')}
      closeLabel={t('close-confirmation')} onClose={() => { if (!busy) setResetRevision(null) }}
      footer={<>
        <Button data-modal-autofocus disabled={busy} onClick={() => { setResetRevision(null) }}>{t('cancel')}</Button>
        <Button variant="primary" disabled={busy || config.status !== 'ready'} onClick={() => { void resetAll() }}>{t('reset')}</Button>
      </>} />
    <Modal open={open && ioMode !== null} title={ioMode === 'export' ? t('export-title') : t('import-title')}
      description={t('io-description')} closeLabel={t('close')} onClose={() => { if (!busy) setIoMode(null) }}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={() => { setIoMode(null) }}>{t('close')}</Button>
        {ioMode === 'import' && <Button variant="primary" disabled={busy || parsedImport === null || parsedImport.valid.length === 0}
          onClick={() => { void applyImport() }}>{t('import-action')}</Button>}
      </>}>
      <textarea
        className={css.ioTextarea}
        aria-label={t('io-json-label')}
        rows={6}
        readOnly={ioMode === 'export'}
        value={ioText}
        onChange={(event) => { if (ioMode === 'import') setIoText(event.target.value) }}
      />
      {ioMode === 'import' && ioText.trim() !== '' && parsedImport === null && <p role="alert">{t('io-invalid-json')}</p>}
      {ioMode === 'import' && parsedImport !== null && parsedImport.unknown.length > 0 && (
        <p role="status">{t('io-unknown', { ids: parsedImport.unknown.join(', ') })}</p>
      )}
    </Modal>
    {toast !== null && <Toast key={toast.seq} text={toast.text} onDone={dismissToast}
      icon={<ShortcutIcon kind={toast.error ? 'error' : 'success'} className={toast.error ? css.toastError : css.toastSuccess} />} />}
  </>
}
