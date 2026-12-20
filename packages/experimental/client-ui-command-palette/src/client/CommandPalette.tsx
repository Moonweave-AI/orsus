/** Global command palette dialog mounted in the shell overlay. */

import { Fragment, useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import clsx from 'clsx'
import {
  IconAgentPresetOutlineRegular,
  IconClockOutlineRegular,
  IconCloseOutlineRegular,
  IconDeliverDocRegular,
  IconLightOutlineRegular,
  IconNewChatOutlineRegular,
  IconPanelLeftOutlineRegular,
  IconPlusOutlineRegular,
  IconProjectAddOutlineRegular,
  IconSearchOutlineRegular,
  IconSlidersTwoOutlineRegular,
  IconEnhanceOutlineRegular,
  EmptyState, Modal, MenuSurface, Toast, kit, Button,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import { parseQuery } from './filter.ts'
import type { CommandPaletteInjected, PaletteFilter, PaletteRow, PaletteSection } from './types.ts'
import css from './CommandPalette.module.css'

type Tab = PaletteFilter | 'ask'
const FILTERS: readonly Tab[] = ['all', 'navigate', 'create', 'commands', 'search']
const ASK_FILTERS: readonly Tab[] = ['all', 'navigate', 'create', 'search', 'ask']
const SEARCH_RESULT_LIMIT = 8

/** Props of the palette overlay. */
export type CommandPaletteProps = PropsLocale<'command-palette'> & InjectFace<CommandPaletteInjected>

function Match({ title, text }: { title: string; text: string }) {
  const at = text ? title.toLowerCase().indexOf(text.toLowerCase()) : -1
  if (at < 0) return <>{title}</>
  return <>{title.slice(0, at)}<mark>{title.slice(at, at + text.length)}</mark>{title.slice(at + text.length)}</>
}

function SectionIcon({ section, size }: { readonly section: PaletteSection; readonly size: number }) {
  switch (section) {
    case 'navigate': return <IconDeliverDocRegular size={size} />
    case 'create': return <IconPlusOutlineRegular size={size} />
    case 'search': return <IconSearchOutlineRegular size={size} />
    case 'commands': return <IconSlidersTwoOutlineRegular size={size} />
  }
}

const actionIcons = new Map([
  ['create:project', IconProjectAddOutlineRegular],
  ['create:automation', IconClockOutlineRegular],
  ['create:session', IconNewChatOutlineRegular],
  ['create:agent', IconAgentPresetOutlineRegular],
  ['command:sidebar', IconPanelLeftOutlineRegular],
  ['command:theme', IconLightOutlineRegular],
])

function RowIcon({ row, size, active }: { row: PaletteRow; size: number; active: boolean }) {
  const contributed = row.renderIcon?.(size, active)
  const Icon = actionIcons.get(row.id)
  return contributed ?? (Icon === undefined ? <SectionIcon section={row.section} size={size} /> : <Icon size={size} />)
}

/**
 * Palette dialog: a combobox over grouped rows with section filter pills.
 * Arrow keys move the highlight, Enter runs it, Tab cycles sections, and Escape closes through the modal layer.
 * @param props - palette snapshot hook, actions and localized translator.
 * @returns the dialog, or null while closed.
 */
export function CommandPalette({
  usePalette, useCaptureNotice, close, dismissCaptureNotice, setFilter, setQuery, setSelectedIndex, selectItem, t,
}: CommandPaletteProps) {
  const state = usePalette(value => value)
  const capture = useCaptureNotice(value => value)
  const parsed = parseQuery(state.query, state.filter)
  const rows = state.rows
  const mode = state.mode
  const activeTab = mode?.prefix === '@' ? 'ask' : parsed.filter
  const tabs = state.canAsk ? ASK_FILTERS : FILTERS
  const [showAll, setShowAll] = useState(false)
  useEffect(() => { setShowAll(false) }, [state.query, state.filter])
  const shouldTruncate = mode === null && parsed.text !== '' && !showAll && rows.length > SEARCH_RESULT_LIMIT
  const visibleRows = shouldTruncate ? rows.slice(0, SEARCH_RESULT_LIMIT) : rows
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()
  const optionId = (index: number): string => `${listId}-${String(index)}`

  const inputValue = mode === null ? state.query : state.query.trimStart().slice(1)
  const changeTab = (tab: Tab): void => {
    if (tab === 'ask') setQuery(`@${mode === null ? parsed.text : inputValue}`)
    else setFilter(tab, mode === null ? parsed.text : inputValue)
    input.current?.focus()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && mode?.prefix === '@' && inputValue !== '') {
      event.preventDefault()
      setQuery('@')
      return
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && /^[1-5]$/.test(event.key)) {
      const tab = tabs[Number(event.key) - 1]
      if (tab !== undefined) {
        event.preventDefault()
        changeTab(tab)
      }
      return
    }
    if (event.key === 'Tab') {
      const index = tabs.indexOf(activeTab)
      const tab = tabs[(Math.max(0, index) + (event.shiftKey ? tabs.length - 1 : 1)) % tabs.length]
      if (tab !== undefined) {
        event.preventDefault()
        changeTab(tab)
      }
      return
    }
    if (mode !== null) return
    const last = visibleRows.length - 1
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        if (last >= 0) setSelectedIndex(Math.min(last, state.selectedIndex + 1))
        return
      case 'ArrowUp':
        event.preventDefault()
        if (last >= 0) setSelectedIndex(Math.max(0, state.selectedIndex - 1))
        return
      case 'Enter': {
        event.preventDefault()
        const row = visibleRows[state.selectedIndex]
        if (row !== undefined) void selectItem(row.id)
        return
      }
    }
  }

  const active = visibleRows[state.selectedIndex] === undefined ? undefined : optionId(state.selectedIndex)

  const scopeItems = tabs.map(filter => ({
    id: filter,
    label: filter === 'all' || filter === 'ask' ? t(`filter.${filter}`) : t(`section.${filter}`),
  }))

  const dialog = (
    <Modal headless open={state.open} placement="palette" onClose={close} title={t('title')} shortcutModal="command-palette" className={css.dialog as string}>
      <div className={css.searchBar}>
        <span className={css.searchIcon}>
          {mode === null ? <IconSearchOutlineRegular size={16} /> : <IconEnhanceOutlineRegular size={16} />}
        </span>
        <input
          ref={input}
          type="text"
          data-modal-autofocus
          className={css.input}
          value={inputValue}
          placeholder={t(mode === null ? 'placeholder' : 'ask.placeholder')}
          aria-label={t(mode === null ? 'aria.search' : 'ask.placeholder')}
          role={mode === null ? 'combobox' : undefined}
          aria-expanded={mode === null ? rows.length > 0 : undefined}
          aria-controls={mode === null ? listId : undefined}
          aria-activedescendant={active}
          aria-autocomplete={mode === null ? 'list' : undefined}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => { setQuery(mode === null ? event.target.value : mode.prefix + event.target.value) }}
          onKeyDown={onKeyDown}
        />
        <span className={css.scopeControl}>
          <kit.Segmented
            items={scopeItems}
            value={activeTab}
            onChange={changeTab}
            aria-label={t('aria.filters')}
          />
        </span>
        <kit.IconButton icon={IconCloseOutlineRegular} label={t('hint.close')} size="xs" onClick={close} />
      </div>

      {mode !== null ? (
        <div className={css.mode}>{mode.render({
          text: mode.text,
          setText: (value) => {
            setQuery(mode.prefix + value)
            input.current?.focus()
          },
          close,
        })}</div>
      ) : (
        <>
          {state.runFailed && <p role="alert" className={css.notice}>{t('error.run')}</p>}
          {state.failedSources > 0 && <p role="status" className={css.notice}>{t('error.search')}</p>}

          <div className={css.body}>
            <MenuSurface id={listId} className={css.list} role="listbox" aria-label={t('aria.results')}>
              {rows.length === 0
                ? (
                  <div className={css.empty} role="status">
                    <EmptyState
                      compact
                      icon={<IconSearchOutlineRegular size={20} />}
                      title={state.searching ? t('searching') : t('empty.title')}
                      body={state.searching ? undefined : t('empty.description')}
                      action={!state.searching && state.canAsk && parsed.text !== ''
                        ? <Button size="xs" variant="primary" onClick={() => { setQuery(`@${parsed.text}`); input.current?.focus() }}>{t('ask.fallback', { query: parsed.text })}</Button>
                        : !state.searching && (state.query !== '' || state.filter !== 'all')
                          ? <Button size="xs" variant="secondary" onClick={() => { setFilter('all', ''); input.current?.focus() }}>{t('aria.clear')}</Button>
                          : undefined}
                    />
                  </div>
                )
                : visibleRows.map((row, index) => (
                  <Fragment key={row.id}>
                    {(visibleRows[index - 1]?.section !== row.section || visibleRows[index - 1]?.recent !== row.recent) && (
                      <div className={css.sectionHeading} role="presentation">{t(row.recent === true ? 'group.recent' : `group.${row.section}`)}</div>
                    )}
                    <div
                      id={optionId(index)}
                      role="option"
                      aria-selected={index === state.selectedIndex}
                      className={clsx(css.item, index === state.selectedIndex && css.itemSelected)}
                      ref={(element) => {
                        if (index === state.selectedIndex && element !== null && typeof element.scrollIntoView === 'function') {
                          element.scrollIntoView({ block: 'nearest' })
                        }
                      }}
                      onClick={() => { void selectItem(row.id) }}
                      onPointerMove={() => { if (state.selectedIndex !== index) setSelectedIndex(index) }}
                    >
                      <span className={css.itemIcon} data-section={row.section}>
                        <RowIcon row={row} size={16} active={index === state.selectedIndex} />
                      </span>
                      <span className={css.itemText}>
                        <Match title={row.title} text={parsed.text} />
                      </span>
                      {row.description !== undefined && <span className={css.itemDesc}>{row.description}</span>}
                      {row.keys.length > 0 && (
                        <span className={css.shortcutKeys}>
                          {row.keys.map((key, index) => <kbd key={`${index}:${key}`}>{key}</kbd>)}
                        </span>
                      )}
                    </div>
                  </Fragment>
                ))}
              {shouldTruncate && (
                <button type="button" className={css.showAll} onClick={() => { setShowAll(true); input.current?.focus() }}>
                  {t('results.showAll', { count: String(rows.length) })}
                </button>
              )}
              {state.searching && rows.length > 0 && <div className={css.sectionHeading} role="status">{t('searching')}</div>}
            </MenuSurface>
          </div>
        </>
      )}
      <div className={css.footer} aria-hidden="true">
        <span className={css.hint}><kbd className={css.keyCap}>↑↓</kbd>{t('hint.navigate')}</span>
        <span className={css.hint}><kbd className={css.keyCap}>↵</kbd>{t('hint.select')}</span>
        <span className={css.hint}><kbd className={css.keyCap}>{t('key.tab')}</kbd>{t('hint.filter')}</span>
        <span className={css.hint}><kbd className={css.keyCap}>{t('key.esc')}</kbd>{t('hint.close')}</span>
      </div>
    </Modal>
  )
  return <>
    {dialog}
    {capture !== null && <Toast key={capture} text={t('capture.done')} tone="success" onDone={() => { dismissCaptureNotice(capture) }} />}
  </>
}
