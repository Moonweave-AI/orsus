// @vitest-environment jsdom
/** The capability editor reports each edit as a whole selection and keeps grants that left the catalog. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentCapabilityEditor } from '../src/AgentCapabilityEditor.tsx'

afterEach(cleanup)

const labels = { model: 'Model', systemPrompt: 'Instructions', skills: 'Skills', mcpServers: 'Servers', plugins: 'Plugins', empty: 'None' }
const options = {
  models: [{ id: 'm1', label: 'Model one' }],
  skills: [{ id: 's1', label: 'Skill one' }],
  mcpServers: [],
  plugins: [],
}
const value = { model: 'm1', systemPrompt: 'be brief', skills: ['s1', 'gone'], mcpServers: [], plugins: [] }

it('reports a model change and an instruction change with the other fields kept', () => {
  const onChange = vi.fn()
  render(<AgentCapabilityEditor value={value} options={options} labels={labels} onChange={onChange}/>)
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: '' } })
  expect(onChange).toHaveBeenLastCalledWith({ ...value, model: '' })
  fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'be thorough' } })
  expect(onChange).toHaveBeenLastCalledWith({ ...value, systemPrompt: 'be thorough' })
})

it('lists a retired grant, lets it be cleared, and shows the empty label for groups without options', () => {
  const onChange = vi.fn()
  render(<AgentCapabilityEditor value={{ ...value, model: 'retired-model' }} options={options} labels={labels} onChange={onChange}/>)
  expect(screen.getByRole('option', { name: 'retired-model' })).toBeTruthy()
  expect(screen.getAllByText('None')).toHaveLength(3)
  fireEvent.click(screen.getByRole('checkbox', { name: 'gone' }))
  expect(onChange).toHaveBeenLastCalledWith({ ...value, model: 'retired-model', skills: ['s1'] })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Skill one' }))
  expect(onChange).toHaveBeenLastCalledWith({ ...value, model: 'retired-model', skills: ['gone'] })
})
