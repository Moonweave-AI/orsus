/** The model control of one CLI agent or worker: a list when the CLI lists its models, else the id as text. */
import { useEffect, useState } from 'react'
import { Input, isComposingKey, Select } from '@moonweaveai/orsus-client-ui-primitives'
import type { HarnessModelOption } from '@moonweaveai/orsus-subagent/harness-types'

/** The id the list uses for the CLI's own default. */
const DEFAULT = '__default__'

/** A controlled model choice; `null` is the CLI's own default. */
export function ModelChoice({ value, models, label, defaultLabel, onChange }: {
  readonly value: string | undefined
  readonly models: readonly HarnessModelOption[] | undefined
  readonly label: string
  readonly defaultLabel: string
  readonly onChange: (model: string | null) => void
}) {
  const [draft, setDraft] = useState(value ?? '')
  useEffect(() => { setDraft(value ?? '') }, [value])
  if (models !== undefined && models.length > 0) {
    return (
      <Select ariaLabel={label} placeholder={defaultLabel} value={value ?? DEFAULT}
        options={[{ id: DEFAULT, label: defaultLabel }, ...models.map(model => ({ id: model.id, label: model.name }))]}
        onChange={(id) => { onChange(id === DEFAULT ? null : id) }} />
    )
  }
  const save = (): void => {
    if (draft.trim() !== (value ?? '')) onChange(draft.trim() === '' ? null : draft.trim())
  }
  return (
    <Input value={draft} aria-label={label} placeholder={defaultLabel}
      onChange={(event) => { setDraft(event.currentTarget.value) }} onBlur={save}
      onKeyDown={(event) => { if (!isComposingKey(event) && event.key === 'Enter') save() }} />
  )
}
