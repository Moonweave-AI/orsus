// @vitest-environment jsdom
/** A roster can draft hiring requests only after the owner confirms a local role and destination. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { RequisitionId } from '@moonweaveai/dsh-experimental-workforce'
import { TeamTemplates } from '../src/team-templates/TeamTemplates.tsx'
import type {} from '../src/team-templates/mount.ts'
import { en } from '../src/team-templates/locales.ts'
import { templateMarkdown, type PortableTemplate, type TemplateDirectory } from '../src/team-templates/types.ts'
import { ok } from './support.client.ts'

const circleId = CircleId('circle')
const directory: TemplateDirectory = {
  circles: [{ id: circleId, name: 'Operations' }],
  residents: [],
  roles: ['Reviewer'],
}
const template: PortableTemplate = {
  kind: 'bot',
  name: 'Aegis',
  members: [{ name: 'Aegis', role: 'Security Auditor' }],
  pausedRoutines: ['Check dependency changes'],
}
const messages: Readonly<Partial<Record<string, string>>> = en
const t = (key: string, params?: Record<string, unknown>): string =>
  (messages[key] ?? key).replace(/\{(\w+)\}/g, (_match, token: string) => String(params?.[token] ?? ''))

function port() {
  return {
    directory: vi.fn(async () => ok<TemplateDirectory | null>(directory)),
    exportTemplate: vi.fn(async () => ok({ markdown: templateMarkdown(template), filename: 'bot.md' as const })),
    previewTemplate: vi.fn(async () => ok({ template, fingerprint: 'reviewed' })),
    importTemplate: vi.fn(async () => ok({
      status: 'complete' as const,
      entries: [{ id: RequisitionId('req-1'), name: 'Aegis', status: 'created' as const }],
    })),
  }
}

afterEach(cleanup)

it('reviews before creating any drafts and invalidates confirmation when the selected role changes', async () => {
  const remote = port()
  const openWorkforce = vi.fn()
  render(<TeamTemplates port={remote} t={t} openWorkforce={openWorkforce} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Team templates' }))
  const sheet = within(screen.getByRole('dialog', { name: 'Portable team & agent templates' }))
  const content = templateMarkdown(template)
  fireEvent.change(sheet.getByLabelText('BotMRR Markdown'), { target: { value: content } })
  await act(async () => { fireEvent.click(sheet.getAllByRole('button', { name: 'Review template' }).at(-1)!) })
  expect(remote.previewTemplate).toHaveBeenCalledWith({ markdown: content }, expect.any(AbortSignal))
  expect(remote.importTemplate).not.toHaveBeenCalled()
  expect(sheet.getByText('Check dependency changes')).toBeDefined()
  const draft = sheet.getByRole('button', { name: 'Draft hiring requests' })
  const checklist = sheet.getByRole('checkbox', { name: 'I’ve reviewed the roster and local roles.' })
  expect(draft).toHaveProperty('disabled', true)
  fireEvent.click(checklist)
  fireEvent.change(sheet.getByLabelText('Destination circle'), { target: { value: circleId } })
  fireEvent.change(sheet.getByLabelText('Local role for Aegis'), { target: { value: 'Reviewer' } })
  expect(checklist).toHaveProperty('checked', false)
  expect(draft).toHaveProperty('disabled', true)
  fireEvent.click(checklist)
  await act(async () => { fireEvent.click(draft) })
  expect(remote.importTemplate).toHaveBeenCalledExactlyOnceWith({
    markdown: content, fingerprint: 'reviewed', circleId, roles: ['Reviewer'],
  }, expect.any(AbortSignal))
  expect(sheet.getByText('Drafted for review')).toBeDefined()
  fireEvent.click(sheet.getByRole('button', { name: 'Open Workforce' }))
  expect(openWorkforce).toHaveBeenCalledOnce()
})

it('omits the affordance when the Host does not expose an owner directory', async () => {
  const remote = port()
  remote.directory.mockResolvedValue(ok(null))
  await act(async () => { render(<TeamTemplates port={remote} t={t} />) })
  expect(screen.queryByRole('button', { name: 'Team templates' })).toBeNull()
})
