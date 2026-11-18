/** Global command palette dialog mounted in the shell overlay. */

import { Fragment, useId, useRef } from 'react'
import type { KeyboardEvent } from 'react'
import clsx from 'clsx'
import {
  IconCloseOutlineRegular,
  IconDeliverDocRegular,
  IconPlusOutlineRegular,
  IconSearchOutlineRegular,
  IconSlidersTwoOutlineRegular,
  Modal, MenuSurface,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import { parseQuery } from './filter.ts'
import { PALETTE_SECTIONS } from './types.ts'
import type { CommandPaletteInjected, PaletteFilter, PaletteSection } from './types.ts'
import css from './CommandPalette.module.css'

const FILTERS: readonly PaletteFilter[] = ['all', ...PALETTE_SECTIONS]

/** Props of the palette overlay. */
export type CommandPaletteProps = PropsLocale<'command-palette'> & InjectFace<CommandPaletteInjected>

function Match({ title, text }: { title: string; text: string }) {
  const at = text ? title.toLowerCase().indexOf(text.toLowerCase()) : -1
  if (at < 0) return <>{title}</>
  return <>{title.slice(0, at)}<mark>{title.slice(at, at + text.length)}</mark>{title.slice(at + text.length)}</>
}

function SectionIcon({ section }: { readonly section: PaletteSection }) {
  switch (section) {
    case 'navigate': return <IconDeliverDocRegular size={14} />
    case 'create': return <IconPlusOutlineRegular size={14} />
    case 'search': return <IconSearchOutlineRegular size={14} />
    case 'commands': return <IconSlidersTwoOutlineRegular size={14} />
  }
}

/**
 * Palette dialog: a combobox over grouped rows with section filter pills.
 * Arrow keys move the highlight, Enter runs it, Tab cycles sections, and Escape closes through the modal layer.
 * @param props - palette snapshot hook, actions and localized translator.
 * @returns the dialog, or null while closed.
 */
export function CommandPalette({ usePalette, close, setFilter, setQuery, setSelectedIndex, selectItem, t }: CommandPaletteProps) {
  const state = usePalette(value => value)
  const parsed = parseQuery(state.query, state.filter)
  const rows = state.rows
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()
  const optionId = (index: number): string => `${listId}-${String(index)}`

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (state.mode !== null) return
    const last = rows.length - 1
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        if (last >= 0) setSelectedIndex(state.selectedIndex >= last ? 0 : state.selectedIndex + 1)
        return
      case 'ArrowUp':
        event.preventDefault()
        if (last >= 0) setSelectedIndex(state.selectedIndex <= 0 ? last : state.selectedIndex - 1)
        return
      case 'Enter': {
        event.preventDefault()
        const row = rows[state.selectedIndex]
        if (row !== undefined) void selectItem(row.id)
        return
      }
      case 'Tab': {
        event.preventDefault()
        const at = FILTERS.indexOf(state.filter)
        // The modulo keeps the index inside the tuple; indexing cannot return undefined here.
        setFilter(FILTERS[(at + (event.shiftKey ? FILTERS.length - 1 : 1)) % FILTERS.length] as PaletteFilter)
        return
      }
    }
  }

  const active = rows[state.selectedIndex] === undefined ? undefined : optionId(state.selectedIndex)

  return (
    <Modal headless open={state.open} onClose={close} title={t('title')} shortcutModal="command-palette" className={css.dialog as string}>
      <div className={css.searchBar}>
        <span className={css.searchIcon}><IconSearchOutlineRegular size={16} /></span>
        <input
          ref={input}
          type="text"
          data-modal-autofocus
          className={css.input}
          value={state.query}
          placeholder={t('placeholder')}
          aria-label={t('aria.search')}
          role="combobox"
          aria-expanded={rows.length > 0}
          aria-controls={listId}
          aria-activedescendant={active}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => { setQuery(event.target.value) }}
          onKeyDown={onKeyDown}
        />
        {state.query.length > 0 && (
          <button type="button" className={css.clearButton} aria-label={t('aria.clear')} onClick={() => { setQuery(''); input.current?.focus() }}>
            <IconCloseOutlineRegular size={14} />
          </button>
        )}
        <button type="button" className={css.escBadge} aria-label={t('hint.close')} onClick={close}>{t('key.esc')}</button>
      </div>

      {state.mode !== null ? (
        <div className={css.mode}>{state.mode.render({ text: state.mode.text, close })}</div>
      ) : (
        <>
          <div className={css.categoryRow} role="tablist" aria-label={t('aria.filters')}>
            {FILTERS.map(filter => (
              <button
                key={filter}
                type="button"
                role="tab"
                tabIndex={-1}
                aria-selected={parsed.filter === filter}
                className={clsx(css.categoryPill, parsed.filter === filter && css.categoryPillActive)}
                onClick={() => { setQuery(parsed.text); setFilter(filter); input.current?.focus() }}
              >
                {filter === 'all' ? t('filter.all') : t(`section.${filter}`)}
              </button>
            ))}
          </div>

          {state.runFailed && <p role="alert" className={css.notice}>{t('error.run')}</p>}
          {state.failedSources > 0 && <p role="status" className={css.notice}>{t('error.search')}</p>}

          <MenuSurface id={listId} className={css.list} role="listbox" aria-label={t('aria.results')}>
            {rows.length === 0
              ? (
                <div className={css.empty} role="status">
                  <div className={css.emptyTitle}>{state.searching ? t('searching') : t('empty.title')}</div>
                  {!state.searching && <div className={css.emptyDesc}>{t('empty.description')}</div>}
                  {!state.searching && (state.query !== '' || state.filter !== 'all') &&
                    <button type="button" className={css.categoryPill} onClick={() => { setFilter('all'); setQuery(''); input.current?.focus() }}>{t('aria.clear')}</button>}
                </div>
              )
              : rows.map((row, index) => (
                <Fragment key={row.id}>
                  {rows[index - 1]?.section !== row.section && (
                    <div className={css.sectionHeading} role="presentation">{t(`section.${row.section}`)}</div>
                  )}
                  <div
                    id={optionId(index)}
                    role="option"
                    aria-selected={index === state.selectedIndex}
                    className={clsx(css.item, index === state.selectedIndex && css.itemSelected)}
                    ref={(element) => { if (index === state.selectedIndex) element?.scrollIntoView?.({ block: 'nearest' }) }}
                    onClick={() => { void selectItem(row.id) }}
                    onPointerMove={() => { if (state.selectedIndex !== index) setSelectedIndex(index) }}
                  >
                    <span className={css.itemIcon}><SectionIcon section={row.section} /></span>
                    <span className={css.itemText}>
                      <span className={css.itemTitle}><Match title={row.title} text={parsed.text} /></span>
                      {row.description !== undefined && (
                        <span className={css.itemDesc}><Match title={row.description} text={parsed.text} /></span>
                      )}
                    </span>
                    {row.keys.length > 0 && (
                      <span className={css.shortcutKeys} aria-hidden="true">
                        {row.keys.map(key => <kbd key={key} className={css.keyCap}>{key}</kbd>)}
                      </span>
                    )}
                  </div>
                </Fragment>
              ))}
            {state.searching && rows.length > 0 && <div className={css.sectionHeading} role="status">{t('searching')}</div>}
          </MenuSurface>

          <div className={css.footer} aria-hidden="true">
            <span className={css.hint}><kbd className={css.keyCap}>↑↓</kbd>{t('hint.navigate')}</span>
            <span className={css.hint}><kbd className={css.keyCap}>↵</kbd>{t('hint.select')}</span>
            <span className={css.hint}><kbd className={css.keyCap}>{t('key.tab')}</kbd>{t('hint.filter')}</span>
            <span className={css.hint}><kbd className={css.keyCap}>{t('key.esc')}</kbd>{t('hint.close')}</span>
          </div>
        </>
      )}
    </Modal>
  )
}
