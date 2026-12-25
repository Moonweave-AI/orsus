/**
 * Canonical single- and multi-select person picker shared across Work, Goals, Docs, and People.
 * Renders unified {@link PersonAvatar} entries with online indicators, localized Agent badges,
 * Humans/Agents grouping, optional Unassigned row, search filtering, and keyboard navigation.
 * @module @moonweaveai/orsus-client-ui-primitives/kit/shared/PersonPicker
 */

import { Button } from '../../Button.tsx'
import { Fragment, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react'
import { Check, ChevronDown, Search, User, UserX } from 'lucide-react'
import { MenuSurface } from '../../MenuSurface.tsx'
import { AvatarStack, PersonAvatar } from '../../ds/Avatar.tsx'
import { Badge } from '../Badge.tsx'
import { cx } from '../cx.ts'
import { I } from '../Icon.tsx'
import { useLabT } from './copy.ts'
import { Popover } from './Popover.tsx'
import css from '../kit.module.css'
import { isComposingKey } from '../../keyboard-composition.ts'

/** One selectable human or agent entry in {@link PersonPicker}. */
export interface PersonPickerItem {
  /** Stable person or agent identifier. */
  readonly id: string
  /** Display name shown in the option row and trigger summary. */
  readonly name: string
  /** Entity kind: `'human'` or `'agent'` (defaults to `'human'`). */
  readonly kind?: 'human' | 'agent' | undefined
  /** Optional persisted agent avatar specification (`"<shape>:<color>"`). */
  readonly avatar?: string | undefined
  /** Whether to show an online status dot on the avatar. */
  readonly online?: boolean | undefined
  /** Optional secondary line (for example role or handle). */
  readonly subtitle?: string | undefined
  /** Disable selection of this entry. */
  readonly disabled?: boolean | undefined
  /** Optional localized explanation shown when disabled. */
  readonly disabledReason?: string | undefined
}

/** Arguments passed to a custom {@link PersonPicker} `trigger` renderer. */
export interface PersonPickerTriggerProps {
  /** Ref attached to the trigger button to anchor the popover. */
  readonly ref: RefObject<HTMLButtonElement>
  /** Toggle the popover open or closed. */
  readonly onClick: (event?: ReactMouseEvent) => void
  /** Whether the popover is currently open. */
  readonly open: boolean
  /** Currently selected person entries in selection order. */
  readonly selected: readonly PersonPickerItem[]
}

interface PersonPickerBaseProps {
  /** Candidate humans and agents. */
  readonly people: readonly PersonPickerItem[]
  /** Group humans and agents under separate section headings when both kinds are present (default `true`). */
  readonly groupByKind?: boolean | undefined
  /** Show the search filter input at the top of the popover (default `true`). */
  readonly searchable?: boolean | undefined
  /** Optional localized search input placeholder. */
  readonly searchPlaceholder?: string | undefined
  /** Optional localized placeholder shown on the default trigger when nothing is selected. */
  readonly placeholder?: string | undefined
  /** Optional localized empty-search text. */
  readonly emptyLabel?: string | undefined
  /** Optional localized accessible label for the trigger and listbox. */
  readonly ariaLabel?: string | undefined
  /** Custom trigger renderer; omit for the standard select-style trigger. */
  readonly trigger?: ((props: PersonPickerTriggerProps) => ReactNode) | undefined
  /** Disable opening the picker. */
  readonly disabled?: boolean | undefined
  /** Popover width in px (default `268`). */
  readonly width?: number | undefined
  /** Match the default trigger's width (default `false`). */
  readonly matchWidth?: boolean | undefined
  /** Horizontal alignment of the popover relative to the trigger (default `'start'`). */
  readonly align?: 'start' | 'end' | undefined
  /** Compact trigger size (`'sm'`). */
  readonly size?: 'sm' | undefined
  /** Show a localized Agent badge next to agent names (default `true`). */
  readonly showAgentBadge?: boolean | undefined
  /** Show the state dot of agents while they are idle too, as {@link PersonAvatar} `presence` does. */
  readonly presence?: boolean | undefined
  /** Optional localized Agent badge text override. */
  readonly agentBadgeLabel?: string | undefined
  /** Optional localized heading for the Humans section. */
  readonly humansLabel?: string | undefined
  /** Optional localized heading for the Agents section. */
  readonly agentsLabel?: string | undefined
  /** Optional footer node rendered below the option list. */
  readonly footer?: ReactNode | undefined
  /** Optional localized clear button label in multi-select mode. */
  readonly clearLabel?: string | undefined
}

/** Single-select props for {@link PersonPicker}. */
export interface SinglePersonPickerProps extends PersonPickerBaseProps {
  /** Single-select mode (default). */
  readonly multiple?: false | undefined
  /** Selected person id, or `null`/`undefined` when unassigned. */
  readonly value: string | null | undefined
  /** Called with the picked person id, or `null` when Unassigned is chosen. */
  readonly onChange: (id: string | null) => void
  /** Include an Unassigned option at the top of the list (default `false`). */
  readonly allowUnassigned?: boolean | undefined
  /** Optional localized label for the Unassigned option and trigger state. */
  readonly unassignedLabel?: string | undefined
}

/** Multi-select props for {@link PersonPicker}. */
export interface MultiPersonPickerProps extends PersonPickerBaseProps {
  /** Multi-select mode: shows checkboxes and keeps the popover open on selection. */
  readonly multiple: true
  /** Selected person ids. */
  readonly value: readonly string[]
  /** Called with the updated list of selected person ids. */
  readonly onChange: (ids: string[]) => void
  /** Unassigned row is unavailable in multi-select mode. */
  readonly allowUnassigned?: false | undefined
  /** Unused in multi-select mode. */
  readonly unassignedLabel?: string | undefined
}

/** Props of {@link PersonPicker}. */
export type PersonPickerProps = SinglePersonPickerProps | MultiPersonPickerProps

/**
 * Canonical person & agent picker supporting single- and multi-select, live search,
 * optional Unassigned item, unified {@link PersonAvatar}, localized Agent badges,
 * Humans/Agents grouping, and keyboard navigation.
 * @param props - people list, selection state, change handler, and optional presentation overrides.
 * @returns the trigger and its portaled listbox popover.
 */
export function PersonPicker(props: PersonPickerProps): ReactNode {
  const {
    people,
    groupByKind = true,
    searchable = true,
    searchPlaceholder,
    placeholder,
    emptyLabel,
    ariaLabel,
    trigger,
    disabled = false,
    width = 268,
    matchWidth = false,
    align = 'start',
    size,
    showAgentBadge = true,
    presence,
    agentBadgeLabel,
    humansLabel,
    agentsLabel,
    footer,
    clearLabel,
  } = props
  const t = useLabT()
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')

  const isMultiple = props.multiple === true
  const selectedIds: readonly string[] = isMultiple
    ? props.value
    : (props.value !== null && props.value !== undefined && props.value !== '' ? [props.value] : [])
  const peopleById = new Map(people.map(person => [person.id, person]))
  const selectedItems = selectedIds
    .map(id => peopleById.get(id))
    .filter((item): item is PersonPickerItem => item !== undefined)

  const close = (): void => {
    setOpen(false)
    setQuery('')
  }

  const toggleOpen = (event?: ReactMouseEvent): void => {
    event?.stopPropagation()
    if (disabled) return
    if (open) close()
    else setOpen(true)
  }

  const unassignedText = props.unassignedLabel ?? t('unassigned')
  const badgeText = agentBadgeLabel ?? t('agentBadge')
  const searchPh = searchPlaceholder ?? t('searchPeople')
  const needle = query.trim().toLowerCase()

  const filtered = needle === ''
    ? people
    : people.filter(person => `${person.name} ${person.subtitle ?? ''} ${person.kind === 'agent' ? badgeText : ''}`.toLowerCase().includes(needle))

  const showUnassigned = !isMultiple
    && props.allowUnassigned === true
    && (needle === '' || unassignedText.toLowerCase().includes(needle))

  const hasHumansInSource = people.some(person => person.kind !== 'agent')
  const hasAgentsInSource = people.some(person => person.kind === 'agent')
  const shouldGroup = groupByKind && hasHumansInSource && hasAgentsInSource

  const sections: readonly { readonly heading: string | undefined; readonly items: readonly PersonPickerItem[] }[] = shouldGroup
    ? [
      { heading: humansLabel ?? t('personGroupHumans'), items: filtered.filter(person => person.kind !== 'agent') },
      { heading: agentsLabel ?? t('personGroupAgents'), items: filtered.filter(person => person.kind === 'agent') },
    ].filter(section => section.items.length > 0)
    : (filtered.length > 0 ? [{ heading: undefined, items: filtered }] : [])

  const pickUnassigned = (): void => {
    if (isMultiple) return
    props.onChange(null)
    close()
    ref.current?.focus()
  }

  const pickPerson = (person: PersonPickerItem): void => {
    if (person.disabled === true) return
    if (isMultiple) {
      const next = selectedIds.includes(person.id)
        ? selectedIds.filter(id => id !== person.id)
        : [...selectedIds, person.id]
      props.onChange(next)
      return
    }
    props.onChange(person.id)
    close()
    ref.current?.focus()
  }

  const triggerContent = (): ReactNode => {
    if (selectedItems.length === 0) {
      return (
        <span className={cx(css.row, css.gap2, css.grow, css.trunc)} style={{ color: 'var(--dsw-text-3)' }}>
          <I icon={User} size={14} />
          <span className={css.trunc}>{placeholder ?? unassignedText}</span>
        </span>
      )
    }
    if (!isMultiple || selectedItems.length === 1) {
      const first = selectedItems[0]
      if (first === undefined) return null
      return (
        <span className={cx(css.row, css.gap2, css.grow, css.trunc)}>
          <PersonAvatar
            id={first.id}
            name={first.name}
            kind={first.kind}
            avatar={first.avatar}
            online={first.online}
            presence={presence}
            size={18}
          />
          <span className={css.trunc}>{first.name}</span>
          {first.kind === 'agent' && showAgentBadge && <Badge>{badgeText}</Badge>}
        </span>
      )
    }
    return (
      <span className={cx(css.row, css.gap2, css.grow, css.trunc)}>
        <AvatarStack people={selectedItems} max={3} size={18} presence={presence} />
        <span className={css.trunc}>{t('selected', { length: selectedItems.length })}</span>
      </span>
    )
  }

  const triggerNode = trigger !== undefined
    ? trigger({ ref, onClick: toggleOpen, open, selected: selectedItems })
    : (
      <button
        ref={ref}
        type="button"
        className={cx(css.input, css.selectTrigger)}
        data-size={size}
        data-s={disabled ? 'disabled' : open ? 'focus' : undefined}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={toggleOpen}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !disabled) {
            event.preventDefault()
            setOpen(true)
          }
        }}
      >
        {triggerContent()}
        <I icon={ChevronDown} size={14} />
      </button>
    )

  const firstEnabledPerson = sections.flatMap(section => section.items).find(person => person.disabled !== true)

  return (
    <>
      {triggerNode}
      <Popover
        anchor={ref}
        open={open}
        onClose={close}
        align={align}
        matchWidth={matchWidth && trigger === undefined}
        width={width}
        role="presentation"
      >
        <MenuSurface compact>
          {searchable && (
            <div data-sel-search="" className={css.selSearch}>
              <Search size={14} />
              <input
                autoFocus
                value={query}
                onChange={(event) => { setQuery(event.target.value) }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !isComposingKey(event)) {
                    event.preventDefault()
                    if (firstEnabledPerson !== undefined) pickPerson(firstEnabledPerson)
                    else if (showUnassigned) pickUnassigned()
                  }
                }}
                placeholder={searchPh}
                aria-label={searchPh}
              />
            </div>
          )}
          <div role="listbox" aria-label={ariaLabel} className={css.selList} aria-multiselectable={isMultiple || undefined}>
            {showUnassigned && (
              <button
                type="button"
                role="option"
                aria-selected={selectedIds.length === 0}
                tabIndex={-1}
                className={cx(css.menuItem, css.selOpt)}
                onClick={pickUnassigned}
              >
                <span className={css.personUnassignedIcon} aria-hidden="true">
                  <UserX size={14} />
                </span>
                <span className={cx(css.grow, css.trunc)}>{unassignedText}</span>
                {selectedIds.length === 0 && <Check size={14} />}
              </button>
            )}
            {!showUnassigned && sections.length === 0 && (
              <div className={cx(css.selEmpty, css.tUiReg, css.c3)}>{emptyLabel ?? t('noMatches')}</div>
            )}
            {sections.map((section, sectionIndex) => (
              <Fragment key={section.heading ?? `section-${sectionIndex}`}>
                {section.heading !== undefined && (
                  <div className={cx(css.selGroup, css.tLabel)} role="presentation">{section.heading}</div>
                )}
                {section.items.map((person) => {
                  const isSelected = selectedIds.includes(person.id)
                  const sub = person.disabled === true && person.disabledReason !== undefined
                    ? person.disabledReason
                    : person.subtitle
                  return (
                    <button
                      key={person.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={person.disabled || undefined}
                      data-s={person.disabled === true ? 'disabled' : undefined}
                      data-two={sub !== undefined && sub !== '' ? true : undefined}
                      tabIndex={-1}
                      title={person.disabledReason}
                      className={cx(css.menuItem, css.selOpt)}
                      onClick={() => { pickPerson(person) }}
                    >
                      {isMultiple && (
                        <span className={css.check} data-on={isSelected}>
                          {isSelected && <Check size={12} strokeWidth={2.5} />}
                        </span>
                      )}
                      <PersonAvatar
                        id={person.id}
                        name={person.name}
                        kind={person.kind}
                        avatar={person.avatar}
                        online={person.online}
                        presence={presence}
                        size={20}
                      />
                      <span className={cx(css.grow, css.col)} style={{ minWidth: 0 }}>
                        <span className={cx(css.row, css.gap1)} style={{ minWidth: 0 }}>
                          <span className={css.trunc}>{person.name}</span>
                          {person.kind === 'agent' && showAgentBadge && <Badge>{badgeText}</Badge>}
                        </span>
                        {sub !== undefined && sub !== '' && (
                          <span className={cx(css.tCaption, css.c3, css.trunc)}>{sub}</span>
                        )}
                      </span>
                      {!isMultiple && isSelected && <Check size={14} />}
                    </button>
                  )
                })}
              </Fragment>
            ))}
          </div>
          {(footer !== undefined || (isMultiple && selectedIds.length > 0)) && (
            <div className={css.selFoot}>
              {isMultiple && selectedIds.length > 0 && (
                <Button size="xs" className={css.selClear} onClick={() => { props.onChange([]) }}>
                  {clearLabel ?? t('clear')} ({selectedIds.length})
                </Button>
              )}
              <span className={css.grow} />
              {footer}
            </div>
          )}
        </MenuSurface>
      </Popover>
    </>
  )
}
