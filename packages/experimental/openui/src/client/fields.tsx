/** Renderers of the form and its fields. Values live in the renderer's form state until a button takes them along. */

import type { ReactNode } from 'react'
import { Checkbox, Input, Select } from '@moonweaveai/orsus-client-ui-primitives'
import { FormNameContext, useFormName, useSetDefaultValue, useStateField } from '@openuidev/react-lang'
import { LIMITS } from '../schema.ts'
import { useBlock } from './context.ts'
import { Children, type PartProps } from './parts.tsx'
import { list, number, text } from './values.ts'
import css from './interface.module.css'

/** Fields and their buttons. It is not an HTML form, so Enter never submits anything. */
export function Form({ props, renderNode }: PartProps): ReactNode {
  const name = text(props.name)
  return (
    <FormNameContext.Provider value={name}>
      <div className={css.column} role="group" aria-label={name}>
        <Children values={props.children} renderNode={renderNode} />
      </div>
    </FormNameContext.Provider>
  )
}

/**
 * Bind one field to the form state and keep its default once the block is complete.
 * @param componentType - the part's name, stored with the value.
 * @param name - the field name.
 * @param fallback - the value the model wrote.
 * @returns the current value and its setter.
 */
export function useField<T extends string | number | boolean>(
  componentType: string, name: string, fallback: T | undefined,
): { value: unknown; set: (value: T) => void } {
  const formName = useFormName()
  const field = useStateField(name, fallback)
  const current: unknown = field.value
  useSetDefaultValue({
    ...(formName === undefined ? {} : { formName }),
    componentType,
    name,
    existingValue: current === fallback ? undefined : current,
    defaultValue: fallback,
  })
  // The stored type follows the field's own inputs, which only ever write `T`.
  const set = field.setValue as (value: T) => void
  return { value: current ?? fallback, set }
}

function Labelled({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <label className={css.field}>
      <span className={css.meta}>{label}</span>
      {children}
    </label>
  )
}

/** A text input. */
export function TextField({ props }: PartProps): ReactNode {
  const written = text(props.value, LIMITS.text)
  const field = useField<string>('TextField', text(props.name), written === '' ? undefined : written)
  const label = text(props.label)
  return (
    <Labelled label={label}>
      <Input className={css.control ?? ''} aria-label={label} maxLength={LIMITS.text}
        placeholder={text(props.placeholder)} value={text(field.value, LIMITS.text)}
        onChange={(event) => { field.set(event.target.value) }} />
    </Labelled>
  )
}

/** A number input. */
export function NumberField({ props }: PartProps): ReactNode {
  const field = useField<number | string>('NumberField', text(props.name), number(props.value))
  const label = text(props.label)
  return (
    <Labelled label={label}>
      <Input className={css.control ?? ''} aria-label={label} type="number"
        min={number(props.min)} max={number(props.max)} value={number(field.value) ?? ''}
        onChange={(event) => { field.set(event.target.value === '' ? '' : Number(event.target.value)) }} />
    </Labelled>
  )
}

/** A date input. */
export function DateField({ props }: PartProps): ReactNode {
  const written = text(props.value)
  const field = useField<string>('DateField', text(props.name), written === '' ? undefined : written)
  const label = text(props.label)
  return (
    <Labelled label={label}>
      <Input className={css.control ?? ''} aria-label={label} type="date" value={text(field.value)}
        onChange={(event) => { field.set(event.target.value) }} />
    </Labelled>
  )
}

/** A choice from a list. */
export function Choice({ props }: PartProps): ReactNode {
  const { t } = useBlock()
  const written = text(props.value)
  const field = useField<string>('Select', text(props.name), written === '' ? undefined : written)
  const label = text(props.label)
  const options = [...new Set(list(props.options, LIMITS.options).items.map(option => text(option)).filter(Boolean))]
  return (
    <div className={css.field}>
      <span className={css.meta} aria-hidden="true">{label}</span>
      <Select className={css.control} ariaLabel={label} placeholder={t('field.choose')}
        options={options.map(option => ({ id: option, label: option }))}
        value={text(field.value) || null} onChange={field.set} />
    </div>
  )
}

/** A yes or no. */
export function Check({ props }: PartProps): ReactNode {
  const field = useField<boolean>('Checkbox', text(props.name), props.checked === true ? true : undefined)
  return <Checkbox label={text(props.label)} checked={field.value === true} onChange={field.set} />
}
