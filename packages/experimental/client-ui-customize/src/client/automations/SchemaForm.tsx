/** The input form of an app operation, generated from its JSON Schema, with event values inserted from a menu. */
import { useRef, type ReactNode } from 'react'
import { Braces } from 'lucide-react'
import { Button, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { CustomizeT } from '../locales.ts'
import { localText, type LocalPair } from './apps.ts'
import { requiredOf, type JsonRecord } from './model.ts'
import css from '../Automations.module.css'

const { Menu, SelectMenu, Switch } = kit

interface Property {
  readonly name: string
  readonly label: string
  readonly help?: string | undefined
  readonly type: 'text' | 'long' | 'number' | 'boolean' | 'choice' | 'list' | 'json'
  readonly choices: readonly string[]
  readonly required: boolean
}

const isRecord = (value: unknown): value is Readonly<Record<string, JsonValue>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const LONG = /body|content|text|message|description|markdown|comment|query|sql/i

/**
 * The fields of an operation's input.
 * @param schema - JSON Schema of an object.
 * @returns one entry per property; required ones first.
 */
export function propertiesOf(schema: JsonValue): readonly Property[] {
  if (!isRecord(schema) || !isRecord(schema['properties'])) return []
  const required = requiredOf(schema)
  return Object.entries(schema['properties']).map(([name, raw]): Property => {
    const spec = isRecord(raw) ? raw : {}
    const choices = Array.isArray(spec['enum']) ? spec['enum'].filter((item): item is string => typeof item === 'string') : []
    const kind = spec['type']
    const items = isRecord(spec['items']) ? spec['items'] : {}
    const type = choices.length > 0 ? 'choice'
      : kind === 'string' ? (LONG.test(name) ? 'long' : 'text')
        : kind === 'number' || kind === 'integer' ? 'number'
          : kind === 'boolean' ? 'boolean'
            : kind === 'array' && items['type'] === 'string' ? 'list' : 'json'
    return {
      name,
      label: typeof spec['title'] === 'string' ? spec['title'] : name,
      help: typeof spec['description'] === 'string' ? spec['description'] : undefined,
      type,
      choices,
      required: required.includes(name),
    }
  }).toSorted((a, b) => Number(b.required) - Number(a.required))
}

/** Text of one stored value as its field shows it. */
function shown(value: JsonValue | undefined, type: Property['type']): string {
  if (value === undefined || value === null) return ''
  if (type === 'list' && Array.isArray(value)) return value.map(item => typeof item === 'string' ? item : JSON.stringify(item)).join('\n')
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** The value a field's text stores; a placeholder or half-typed value stays text. */
function stored(text: string, type: Property['type']): JsonValue | undefined {
  if (text === '') return undefined
  if (type === 'number') return Number.isFinite(Number(text)) && text.trim() !== '' ? Number(text) : text
  if (type === 'list') return text.split('\n')
  if (type === 'json') {
    try {
      return JSON.parse(text) as JsonValue
    } catch (_error) {
      // The member is still typing; the text is kept and reported beside the field.
      return text
    }
  }
  return text
}

/**
 * Render the fields of one operation.
 * @param props - copy, schema, values, the event values that can be inserted, and the change callback.
 * @returns the fields.
 */
export function SchemaForm({ t, schema, value, events, disabled, onChange }: {
  readonly t: CustomizeT
  readonly schema: JsonValue
  readonly value: JsonRecord
  /** Values of the trigger's event that a text may include. */
  readonly events: Readonly<Record<string, LocalPair>>
  readonly disabled?: boolean | undefined
  readonly onChange: (value: JsonRecord) => void
}): ReactNode {
  const inputs = useRef(new Map<string, HTMLInputElement | HTMLTextAreaElement>())
  const set = (name: string, next: JsonValue | undefined): void => {
    const { [name]: _old, ...rest } = value
    onChange(next === undefined ? rest : { ...rest, [name]: next })
  }
  const insert = (property: Property, field: string): void => {
    const text = shown(value[property.name], property.type)
    const input = inputs.current.get(property.name)
    const from = input?.selectionStart ?? text.length
    const to = input?.selectionEnd ?? from
    set(property.name, `${text.slice(0, from)}{{event.${field}}}${text.slice(to)}`)
    input?.focus()
  }
  const keep = (name: string) => (node: HTMLInputElement | HTMLTextAreaElement | null): void => {
    if (node === null) inputs.current.delete(name)
    else inputs.current.set(name, node)
  }
  const eventEntries = Object.entries(events)
  return (
    <div className={css.fields}>
      {propertiesOf(schema).map((property) => {
        const text = shown(value[property.name], property.type)
        const label = property.type === 'json' ? t('au.json', { field: property.label }) : property.label
        const inserts = property.type === 'text' || property.type === 'long' || property.type === 'number' || property.type === 'list'
        const broken = property.type === 'json' && typeof value[property.name] === 'string'
        let control: ReactNode
        if (property.type === 'boolean') {
          control = (
            <Switch label={label} checked={value[property.name] === true} disabled={disabled}
              onChange={(on) => { set(property.name, on) }} />
          )
        } else if (property.type === 'choice') {
          control = (
            <SelectMenu ariaLabel={label} disabled={disabled} value={text} onChange={(next) => { set(property.name, next) }}
              options={property.choices.map(choice => ({ id: choice, label: choice }))} />
          )
        } else if (property.type === 'long' || property.type === 'list' || property.type === 'json') {
          control = (
            <textarea ref={keep(property.name)} className={css.area} rows={3} aria-label={label}
              aria-required={property.required} aria-invalid={broken || undefined}
              disabled={disabled} value={text} onChange={(event) => { set(property.name, stored(event.target.value, property.type)) }} />
          )
        } else {
          control = (
            <input ref={keep(property.name)} className={css.input} aria-label={label} aria-required={property.required} disabled={disabled}
              value={text} onChange={(event) => { set(property.name, stored(event.target.value, property.type)) }} />
          )
        }
        return (
          <div key={property.name} className={css.field}>
            <span className={css.fieldName}>{label}{property.required ? ' *' : ''}</span>
            <div className={css.fieldBody}>
              <div className={css.inline}>
                <div className={css.grow}>{control}</div>
                {inserts && eventEntries.length > 0 && disabled !== true && (
                  <Menu
                    items={eventEntries.map(([field, title]) => ({
                      id: field, label: localText(title), onSelect: () => { insert(property, field) },
                    }))}
                    trigger={props => (
                      <Button
                        {...props}
                        variant="ghost"
                        size="sm"
                        icon={<Braces size={14} />}
                        title={t('au.insert')}
                        aria-label={t('au.insertInto', { field: property.label })}
                      />
                    )}
                  />
                )}
              </div>
              {broken && <span className={css.problem}>{t('au.badJson')}</span>}
              {property.type === 'list' && <span className={css.help}>{t('au.listHint')}</span>}
              {property.help !== undefined && <span className={css.help}>{property.help}</span>}
            </div>
          </div>
        )
      })}
    </div>
  )
}
