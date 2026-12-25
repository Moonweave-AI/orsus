/** The first row of "What agents may do": which part of the account agents may use, chosen in the product's own words. */

import { useEffect, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import type { ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { CustomizeT } from '../locales.ts'
import { failureText } from './failure.ts'
import { local } from './model.ts'
import type { AppsCommands, AppsFailure } from './source.ts'
import css from './directory.module.css'

type Scope = NonNullable<AppPresentation['scope']>

/** One thing that can be chosen. */
export interface ScopeChoice {
  readonly value: string
  readonly label: string
}

/** Read a dotted field of a result row. */
function field(row: JsonValue, name: string): string | undefined {
  let at: JsonValue | undefined = row
  for (const part of name.split('.')) {
    if (typeof at !== 'object' || at === null || Array.isArray(at)) return undefined
    at = (at as Readonly<Record<string, JsonValue>>)[part]
  }
  return typeof at === 'string' || typeof at === 'number' ? String(at) : undefined
}

/**
 * The choices in a read result: its rows are the data itself, or the first list the data holds.
 * @param data - answer of the scope operation.
 * @param scope - which row values identify and name a choice.
 * @returns choices without duplicates.
 */
export function scopeChoices(data: JsonValue, scope: Pick<Scope, 'value' | 'label'>): readonly ScopeChoice[] {
  const rows = Array.isArray(data)
    ? data
    : typeof data === 'object' && data !== null ? Object.values(data).find(value => Array.isArray(value)) : undefined
  const found = new Map<string, string>()
  for (const row of rows ?? []) {
    const value = field(row, scope.value)
    if (value !== undefined) found.set(value, (scope.label === undefined ? undefined : field(row, scope.label)) ?? value)
  }
  return [...found].map(([value, label]) => ({ value, label }))
}

/**
 * Render the scope row.
 * @param props - the app's scope, the connection, and the change command (`null` opens all of the account).
 * @returns the row.
 */
export function ScopeRow({ t, scope, connection, commands, onChange }: {
  readonly t: CustomizeT
  readonly scope: Scope
  readonly connection: ConnectionView
  readonly commands: AppsCommands
  readonly onChange: (scope: readonly string[] | null) => void
}): ReactNode {
  const zh = t('locale.code') === 'zh'
  const name = local(scope.title, zh)
  const [choices, setChoices] = useState<readonly ScopeChoice[] | null>(null)
  const [failure, setFailure] = useState<AppsFailure | null>(null)
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    let live = true
    void commands.read(connection.id, scope.operation, scope.input).then((answer) => {
      if (!live) return
      if (answer.ok) { setChoices(scopeChoices(answer.value.data, scope)); setFailure(null) }
      else setFailure(answer)
    })
    return () => { live = false }
  }, [commands, connection.id, scope, turn])

  const chosen = connection.scope
  const labelOf = (value: string): string => choices?.find(choice => choice.value === value)?.label ?? value
  const value = chosen === undefined ? t('scope.all') : chosen.length === 0 ? t('scope.none') : chosen.map(labelOf).join(t('list.sep'))
  const toggle = (one: string): void => {
    if (chosen === undefined) onChange([one])
    else onChange(chosen.includes(one) ? chosen.filter(item => item !== one) : [...chosen, one])
  }
  // A chosen part the server no longer lists stays visible, so that it can be removed.
  const unlisted = (chosen ?? []).filter(item => !(choices ?? []).some(choice => choice.value === item))
  const offered = [...choices ?? [], ...unlisted.map(item => ({ value: item, label: item }))]

  return (
    <div className={css.line} role="group" aria-label={name}>
      <div className={css.lineText}>
        {name}
        <div className={css.meta}>{t('scope.only')}</div>
        {failure !== null && (
          <div className={css.fieldError} role="alert">
            {failureText(t, failure)} <Button size="xs" variant="ghost" onClick={() => { setTurn(n => n + 1) }}>{t('retry')}</Button>
          </div>
        )}
      </div>
      <kit.Menu
        align="end"
        items={[
          { id: 'all', label: t('scope.all'), checked: chosen === undefined, onSelect: () => { if (chosen !== undefined) onChange(null) } },
          { type: 'sep' as const },
          ...offered.length > 0
            ? offered.map(choice => ({ id: `one:${choice.value}`, label: choice.label, checked: chosen?.includes(choice.value) === true, onSelect: () => { toggle(choice.value) } }))
            : [{ id: 'none', label: choices === null && failure === null ? t('scope.loading') : t('scope.empty'), disabled: true, onSelect: () => undefined }],
        ]}
        trigger={trigger => (
          <Button {...trigger} size="sm" variant="secondary" disabled={!connection.editable} aria-label={t('scope.for', { name, value })}>
            <span className={css.scopeValue}>{value}</span><ChevronDown size={14} aria-hidden="true" />
          </Button>
        )}
      />
    </div>
  )
}
