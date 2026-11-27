/** Global command palette dialog mounted in the shell overlay. */

import { Fragment, useId, useRef } from 'react'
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
  Modal, MenuSurface, Toast,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import { parseQuery } from './filter.ts'
import type { CommandPaletteInjected, PaletteFilter, PaletteRow, PaletteSection } from './types.ts'
import css from './CommandPalette.module.css'

type Tab = PaletteFilter | 'ask'
const FILTERS: readonly Tab[] = ['all', 'navigate', 'create', 'commands', 'search']
const ASK_FILTERS: readonly Tab[] = ['all', 'navigate', 'create', 'search', 'ask']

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

function PalettePreview({ row, t }: { row: PaletteRow | undefined; t: CommandPaletteProps['t'] }) {
  const description = row?.section === 'create' ? t('hint.run') : row?.description
  return (
    <div className={css.preview}>
      {row !== undefined && (
        <>
          <div className={css.previewHead}>
            <span className={css.itemIcon} data-section={row.section}><RowIcon row={row} size={20} active /></span>
            <div className={css.previewTitle}>
              <span>{t(`group.${row.section}`)}</span>
              <strong>{row.title}</strong>
            </div>
          </div>
          {description !== undefined && <p>{description}</p>}
          {row.keys.length > 0 && <div className={css.previewKeys}><span>{t('hint.select')}</span><span>{row.keys.join(' ')}</span></div>}
          <span className={css.previewOpen}><kbd className={css.keyCap}>↵</kbd>{t('hint.select')}</span>
        </>
      )}
    </div>
  )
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
    const last = rows.length - 1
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
        const row = rows[state.selectedIndex]
        if (row !== undefined) void selectItem(row.id)
        return
      }
    }
  }

  const active = rows[state.selectedIndex] === undefined ? undefined : optionId(state.selectedIndex)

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
        <button type="button" className={css.clearButton} aria-label={t('hint.close')} onClick={close}><IconCloseOutlineRegular size={14} /></button>
      </div>

      <div className={css.categoryRow} role="tablist" aria-label={t('aria.filters')}>
        {tabs.map(filter => (
          <button
            key={filter}
            type="button"
            role="tab"
            tabIndex={-1}
            aria-selected={activeTab === filter}
            className={clsx(css.categoryPill, activeTab === filter && css.categoryPillActive)}
            onClick={() => { changeTab(filter) }}
          >
            {filter === 'all' || filter === 'ask' ? t(`filter.${filter}`) : t(`section.${filter}`)}
          </button>
        ))}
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
                    <div className={css.emptyTitle}>{state.searching ? t('searching') : t('empty.title')}</div>
                    {!state.searching && <div className={css.emptyDesc}>{t('empty.description')}</div>}
                    {!state.searching && (state.query !== '' || state.filter !== 'all') &&
                      <button type="button" className={css.categoryPill} onClick={() => { setFilter('all', ''); input.current?.focus() }}>{t('aria.clear')}</button>}
                  </div>
                )
                : rows.map((row, index) => (
                  <Fragment key={row.id}>
                    {rows[index - 1]?.section !== row.section && (
                      <div className={css.sectionHeading} role="presentation">{t(`group.${row.section}`)}</div>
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
              {state.searching && rows.length > 0 && <div className={css.sectionHeading} role="status">{t('searching')}</div>}
            </MenuSurface>
            <PalettePreview row={rows[state.selectedIndex]} t={t} />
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
