import { useState, type KeyboardEvent, type ReactNode } from 'react'
import type { SpaceMemberRef } from '@moonweaveai/dsh-space/types'
import { memberRefKey } from '@moonweaveai/dsh-space/types'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { NS } from '../client/locales.ts'
import { MemberAvatar } from './MemberAvatar.tsx'
import css from './member.module.css'

/** A member the picker can choose. */
export interface MemberOption {
  /** Reference stored in the property value. */
  readonly ref: SpaceMemberRef
  /** Display name. */
  readonly name: string
}

/** Props of the member picker. */
export interface MemberPickerProps {
  /** Translate in the Space views namespace. */
  readonly t: TranslateNS<typeof NS>
  /** Every selectable human and resident agent. */
  readonly options: readonly MemberOption[]
  /** Currently selected members. */
  readonly value: readonly SpaceMemberRef[]
  /** Whether more than one member can be selected. */
  readonly multiple: boolean
  /** Called with the next selection after a member is toggled. */
  readonly onChange: (next: readonly SpaceMemberRef[]) => void
}

/**
 * List humans and resident agents together in one searchable list. Humans and agents differ only by avatar shape
 * and group heading; selection, search, and the emitted value use the same path for both.
 * @param props - options, selection, multiplicity, and the change callback.
 * @returns the picker.
 */
export function MemberPicker({ t, options, value, multiple, onChange }: MemberPickerProps): ReactNode {
  const [query, setQuery] = useState('')
  const selected = new Set(value.map(memberRefKey))
  const needle = query.trim().toLowerCase()
  const shown = options.filter(option => option.name.toLowerCase().includes(needle))

  function toggle(ref: SpaceMemberRef): void {
    const key = memberRefKey(ref)
    if (selected.has(key)) onChange(value.filter(item => memberRefKey(item) !== key))
    else onChange(multiple ? [...value, ref] : [ref])
  }

  function onKeyDown(event: KeyboardEvent, ref: SpaceMemberRef): void {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    toggle(ref)
  }

  return (
    <div className={css.picker}>
      <input
        className={css.search}
        type="search"
        value={query}
        aria-label={t('member.search')}
        placeholder={t('member.search')}
        onChange={(event) => { setQuery(event.target.value) }}
      />
      <ul className={css.list} role="listbox" aria-multiselectable={multiple}>
        {shown.map((option) => {
          const key = memberRefKey(option.ref)
          return (
            <li
              key={key}
              className={css.option}
              role="option"
              tabIndex={0}
              aria-selected={selected.has(key)}
              onClick={() => { toggle(option.ref) }}
              onKeyDown={(event) => { onKeyDown(event, option.ref) }}
            >
              <MemberAvatar kind={option.ref.kind} name={option.name} />
              <span className={css.name}>{option.name}</span>
              <span className={css.kind}>{t(option.ref.kind === 'human' ? 'member.kind.human' : 'member.kind.agent')}</span>
            </li>
          )
        })}
      </ul>
      {shown.length === 0 && <p className={css.empty} role="status">{t('member.empty')}</p>}
    </div>
  )
}
