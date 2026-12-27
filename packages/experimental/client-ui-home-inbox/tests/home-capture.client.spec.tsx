// @vitest-environment jsdom
/** The capture row: validation, the duplicate warning, and the pickers' choices. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Capture, parseCaptureAssignee, resolveCaptureProject } from '../src/home/Capture.tsx'
import { CAPTURE_TITLE_MAX } from '../src/home/entity.ts'
import { en } from '../src/home/locales.ts'
import { NOW, home, t } from './home.support.client.ts'

afterEach(() => { cleanup() })

function mount(onCapture = vi.fn((_input: unknown) => Promise.resolve(true))) {
  const fields = home()
  render(<Capture t={t} viewer="me" choices={fields.choices} openTitles={fields.openTitles} now={NOW} onCapture={onCapture as never} />)
  return { onCapture, input: screen.getByLabelText(en['capture.label']) }
}

const submit = () => fireEvent.submit(screen.getByLabelText(en['capture.label']).closest('form')!)

describe('Capture', () => {
  it('files a trimmed title due today, then clears the field', async () => {
    const { onCapture, input } = mount()
    fireEvent.change(input, { target: { value: '  Call the bank ' } })
    submit()
    await waitFor(() => { expect((input as HTMLInputElement).value).toBe('') })
    const [request] = onCapture.mock.calls[0] as [{ title: string; due: string; projectId?: string }]
    expect(request.title).toBe('Call the bank')
    expect(new Date(request.due).getDate()).toBe(new Date(NOW).getDate())
    expect(request.projectId).toBeUndefined()
  })

  it('keeps the text when filing fails', async () => {
    const { onCapture, input } = mount(vi.fn(() => Promise.resolve(false)))
    fireEvent.change(input, { target: { value: 'Keep me' } })
    submit()
    await waitFor(() => { expect(onCapture).toHaveBeenCalledOnce() })
    expect((input as HTMLInputElement).value).toBe('Keep me')
  })

  it('rejects an empty and an overlong title', () => {
    const { onCapture, input } = mount()
    submit()
    expect(screen.getByRole('alert').textContent).toBe(en['capture.empty'])
    fireEvent.change(input, { target: { value: 'x'.repeat(CAPTURE_TITLE_MAX + 1) } })
    expect(screen.getByText(`${CAPTURE_TITLE_MAX + 1}/${CAPTURE_TITLE_MAX}`)).toBeTruthy()
    submit()
    expect(screen.getByRole('alert').textContent).toBe(t('capture.long', { max: CAPTURE_TITLE_MAX }))
    expect(onCapture).not.toHaveBeenCalled()
  })

  it('warns about a duplicate title once before filing it', async () => {
    const { onCapture, input } = mount()
    fireEvent.change(input, { target: { value: 'send the report' } })
    expect(screen.getByRole('status').textContent).toBe(t('capture.duplicate', { title: 'Send the report', key: '' }))
    submit()
    expect(onCapture).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe(t('capture.duplicateAck', { title: 'Send the report', key: '' }))
    submit()
    await waitFor(() => { expect(onCapture).toHaveBeenCalledOnce() })
  })

  it('shows that a chat is being opened and does not open a second one meanwhile', async () => {
    let finish: (opened: boolean) => void = () => {}
    const onAsk = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve }))
    const fields = home()
    render(<Capture t={t} viewer="me" choices={fields.choices} openTitles={[]} now={NOW} onCapture={vi.fn() as never} onAsk={onAsk} />)
    const input = screen.getByLabelText(en['capture.label'])
    fireEvent.change(input, { target: { value: 'What is late?' } })
    const ask = screen.getByRole('button', { name: en['capture.ask'] })
    fireEvent.click(ask)
    expect(ask.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(ask)
    await waitFor(() => { expect(onAsk).toHaveBeenCalledOnce() })
    finish(true)
    await waitFor(() => { expect(ask.getAttribute('aria-busy')).toBeNull() })
    expect((input as HTMLInputElement).value).toBe('')
  })

  it('names the task key in the duplicate warning', () => {
    render(<Capture t={t} viewer="me" choices={home().choices} openTitles={[{ id: 't1', title: 'Send the report', key: 'CAN-7' }]} now={NOW} onCapture={vi.fn() as never} />)
    fireEvent.change(screen.getByLabelText(en['capture.label']), { target: { value: 'send the report' } })
    expect(screen.getByRole('status').textContent).toBe('Possible duplicate: CAN-7 "Send the report"')
    submit()
    expect(screen.getByRole('status').textContent).toBe('CAN-7 "Send the report" already exists. Press Enter again to create it anyway.')
  })

  it('files under the chosen project, assignee, and due date', async () => {
    const { onCapture, input } = mount()
    fireEvent.change(input, { target: { value: 'Plan' } })
    fireEvent.click(screen.getByRole('button', { name: en['capture.project'] }))
    fireEvent.click(await screen.findByRole('option', { name: /Launch/ }))
    fireEvent.click(screen.getByRole('button', { name: en['capture.assignee'] }))
    fireEvent.click(await screen.findByRole('option', { name: /Ada/ }))
    fireEvent.click(screen.getByRole('button', { name: en['capture.due'] }))
    fireEvent.click(await screen.findByRole('option', { name: en['due.none'] }))
    submit()
    await waitFor(() => { expect(onCapture).toHaveBeenCalledWith({ title: 'Plan', projectId: 'p1', assignee: { kind: 'agent', id: 'a1' } }) })
  })

  it('names the member as Me and offers a next-Monday due date', async () => {
    const { onCapture, input } = mount()
    fireEvent.change(input, { target: { value: 'Plan' } })
    fireEvent.click(screen.getByRole('button', { name: en['capture.assignee'] }))
    fireEvent.click(await screen.findByRole('option', { name: new RegExp(en['capture.me']) }))
    fireEvent.click(screen.getByRole('button', { name: en['capture.due'] }))
    fireEvent.click(await screen.findByRole('option', { name: en['due.monday'] }))
    submit()
    await waitFor(() => { expect(onCapture).toHaveBeenCalledOnce() })
    const [request] = onCapture.mock.calls[0] as [{ assignee: unknown; due: string }]
    expect(request.assignee).toEqual({ kind: 'person', id: 'me' })
    expect(new Date(request.due).getDay()).toBe(1)
  })

  it('lists an agent without a role, and keeps the pickers open while a menu is showing', async () => {
    const fields = home({ choices: { projects: [], people: [], agents: [{ id: 'a2', name: 'Bare' }] } })
    render(<Capture t={t} viewer="me" choices={fields.choices} openTitles={[]} now={NOW} onCapture={vi.fn() as never} />)
    const input = screen.getByLabelText(en['capture.label'])
    fireEvent.focus(input)
    fireEvent.click(screen.getByRole('button', { name: en['capture.assignee'] }))
    expect(await screen.findByRole('option', { name: /Bare/ })).toBeTruthy()
    fireEvent.blur(input, { relatedTarget: document.body })
    expect(screen.getByRole('button', { name: en['capture.due'] })).toBeTruthy()
  })

  it('submits work immediately, retaining failed prompts and showing due dates only for saved tasks', async () => {
    const onAsk = vi.fn(async () => false)
    const onCapture = vi.fn(async () => true)
    const fields = home()
    render(<Capture t={t} viewer="me" choices={fields.choices} openTitles={fields.openTitles} now={NOW} onCapture={onCapture} onAsk={onAsk} />)
    const input = screen.getByLabelText<HTMLInputElement>(en['capture.label'])
    fireEvent.focus(input)
    expect(screen.queryByRole('button', { name: en['capture.due'] })).toBeNull()
    const prompt = 'x'.repeat(500)
    fireEvent.change(input, { target: { value: prompt } })
    submit()
    expect((await screen.findByRole('alert')).textContent).toBe(en['capture.askFailed'])
    expect(onAsk).toHaveBeenCalledWith({ prompt })
    expect(onCapture).not.toHaveBeenCalled()
    expect(input.value).toBe(prompt)
    fireEvent.click(screen.getByRole('button', { name: en['capture.mode'] }))
    fireEvent.click(await screen.findByRole('option', { name: en['capture.submit'] }))
    expect(screen.getByRole('button', { name: en['capture.due'] })).toBeTruthy()
    fireEvent.change(input, { target: { value: 'Save this' } })
    submit()
    await waitFor(() => { expect(input.value).toBe('') })
    expect(onCapture).toHaveBeenCalledOnce()
    expect(onAsk).toHaveBeenCalledOnce()
  })

  it('counts characters in the warning colour once past the limit', () => {
    const { input } = mount()
    fireEvent.change(input, { target: { value: 'x'.repeat(CAPTURE_TITLE_MAX - 10) } })
    expect(screen.getByText(`${CAPTURE_TITLE_MAX - 10}/${CAPTURE_TITLE_MAX}`)).toBeTruthy()
  })

  it('offers to create a project inline when searching for a new project name', async () => {
    const onCreateProject = vi.fn(() => Promise.resolve('p-new'))
    const onCapture = vi.fn(() => Promise.resolve(true))
    const fields = home()
    render(
      <Capture t={t} viewer="me" choices={fields.choices} openTitles={fields.openTitles} now={NOW}
        onCapture={onCapture as never} onCreateProject={onCreateProject} />,
    )
    const input = screen.getByLabelText(en['capture.label'])
    fireEvent.change(input, { target: { value: 'Kickoff' } })
    fireEvent.click(screen.getByRole('button', { name: en['capture.project'] }))
    const search = await screen.findByPlaceholderText(en['capture.projectSearch'])
    fireEvent.change(search, { target: { value: 'Alpha' } })
    fireEvent.click(await screen.findByRole('option', { name: t('capture.createProject', { name: 'Alpha' }) }))
    await waitFor(() => { expect(onCreateProject).toHaveBeenCalledWith('Alpha') })
    submit()
    await waitFor(() => { expect(onCapture).toHaveBeenCalledWith(expect.objectContaining({ title: 'Kickoff', projectId: 'p-new' })) })
  })

  it('handles clearing or deselecting a project without throwing and preserves colons in assignee ids', async () => {
    expect(resolveCaptureProject([])).toEqual({ kind: 'select', id: '' })
    expect(resolveCaptureProject([''])).toEqual({ kind: 'select', id: '' })
    expect(resolveCaptureProject(['__new:   '])).toEqual({ kind: 'select', id: '' })
    expect(resolveCaptureProject(['__new:Roadmap'])).toEqual({ kind: 'create', name: 'Roadmap' })
    expect(resolveCaptureProject(['proj:ns:1'])).toEqual({ kind: 'select', id: 'proj:ns:1' })

    expect(parseCaptureAssignee('-')).toBeUndefined()
    expect(parseCaptureAssignee('malformed')).toBeUndefined()
    expect(parseCaptureAssignee('unknown:1')).toBeUndefined()
    expect(parseCaptureAssignee('person:')).toBeUndefined()
    expect(parseCaptureAssignee('person:principal:local:42')).toEqual({ kind: 'person', id: 'principal:local:42' })
    expect(parseCaptureAssignee('agent:resident:org:alpha:9')).toEqual({ kind: 'agent', id: 'resident:org:alpha:9' })

    const onCapture = vi.fn(() => Promise.resolve(true))
    const fields = home({
      choices: {
        projects: [{ id: 'proj:ns:1', title: 'Colon Project' }],
        people: [{ id: 'principal:local:42', name: 'Noor' }],
        agents: [{ id: 'resident:org:alpha:9', name: 'Ada' }],
      },
    })
    render(<Capture t={t} viewer="me" choices={fields.choices} openTitles={[]} now={NOW} onCapture={onCapture as never} />)
    const input = screen.getByLabelText(en['capture.label'])
    fireEvent.change(input, { target: { value: 'Colon check' } })
    fireEvent.click(screen.getByRole('button', { name: en['capture.project'] }))
    fireEvent.click(await screen.findByRole('option', { name: /Colon Project/ }))
    fireEvent.click(screen.getByRole('button', { name: en['capture.project'] }))
    fireEvent.click(await screen.findByRole('option', { name: en['capture.projectNone'] }))
    fireEvent.click(screen.getByRole('button', { name: en['capture.assignee'] }))
    fireEvent.click(await screen.findByRole('option', { name: /Ada/ }))
    fireEvent.click(screen.getByRole('button', { name: en['capture.due'] }))
    fireEvent.click(await screen.findByRole('option', { name: en['due.none'] }))
    submit()
    await waitFor(() => {
      expect(onCapture).toHaveBeenCalledWith({
        title: 'Colon check',
        assignee: { kind: 'agent', id: 'resident:org:alpha:9' },
      })
    })
  })
})

describe('Capture for a viewer', () => {
  it('takes no text and says why', () => {
    const fields = home()
    render(<Capture t={t} viewer="me" locked={en['viewer.reason']} choices={fields.choices} openTitles={fields.openTitles} now={NOW} onCapture={vi.fn()} />)
    expect(screen.getByLabelText(en['capture.label'])).toHaveProperty('disabled', true)
    const submit = screen.getByTitle(en['viewer.reason'])
    expect(submit).toHaveProperty('disabled', true)
  })
})
