/** Controlled editor for the capabilities granted to an agent. */
import css from './AgentCapabilityEditor.module.css'

interface CapabilitySelection {
  readonly model: string
  readonly systemPrompt: string
  readonly skills: readonly string[]
  readonly mcpServers: readonly string[]
  readonly plugins: readonly string[]
}
interface CapabilityOption { readonly id: string; readonly label: string }
type Group = 'skills' | 'mcpServers' | 'plugins'

/** Edit the agent model, full instructions, and selected grants from the supplied catalog.
 * @param props - draft, catalog and localized field names provided by the owning page.
 * @returns labeled form controls.
 */
export function AgentCapabilityEditor(props: {
  value: CapabilitySelection
  onChange: (value: CapabilitySelection) => void
  options: Readonly<Record<Group | 'models', readonly CapabilityOption[]>>
  labels: Readonly<Record<keyof CapabilitySelection | 'empty', string>>
  disabled?: boolean
}) {
  const { value, options, labels, onChange } = props
  return <fieldset className={css.editor} disabled={props.disabled}>
    <label>{labels.model}
      <select value={value.model} onChange={(event) => { onChange({ ...value, model: event.currentTarget.value }) }}>
        <option value="">{labels.empty}</option>
        {value.model !== '' && !options.models.some(item => item.id === value.model) &&
          <option value={value.model}>{value.model || labels.empty}</option>}
        {options.models.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
    </label>
    <label>{labels.systemPrompt}
      <textarea rows={6} value={value.systemPrompt}
        onChange={(event) => { onChange({ ...value, systemPrompt: event.currentTarget.value }) }}/>
    </label>
    {(['skills', 'mcpServers', 'plugins'] as const).map((group) => {
      const catalog = options[group]
      const retained = value[group].filter(id => !catalog.some(item => item.id === id))
      return <fieldset key={group} className={css.options}>
        <legend>{labels[group]}</legend>
        {!catalog.length && !retained.length && <span>{labels.empty}</span>}
        {[...catalog, ...retained.map(id => ({ id, label: id }))].map(option => <label key={option.id}>
          <input type="checkbox" checked={value[group].includes(option.id)} onChange={(event) => {
            const next = event.currentTarget.checked ? [...value[group], option.id] : value[group].filter(id => id !== option.id)
            onChange({ ...value, [group]: next })
          }}/>{option.label}
        </label>)}
      </fieldset>
    })}
  </fieldset>
}
