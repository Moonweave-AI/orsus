// @vitest-environment jsdom
/** Opening a saved Space page through the mounted Web sidebar. */
import { expect, onTestFinished, vi } from 'vitest'
import { fireEvent, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@moonweaveai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@moonweaveai/dsh-client-test-runtime/src/assembly/index.ts'
import { en } from '../src/client/locales.ts'
import { api } from './space-api.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp }, { mount: true })

test('opens a saved page from the Web sidebar and selects the visible row', async ({ mock, start }) => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Evidence library')
  await host.space.createPage({ spaceId: space.id, title: 'First document', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'First stored document' })
  const target = await host.space.createPage({ spaceId: space.id, title: 'Field measurements', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'The field readings are retained.' })
  const visit = vi.fn(host.api.visitPage)
  mock.load({ unary: {
    'space/listSpaces': { ok: true, value: { spaces: [space] } }, 'space/watchMount': { ok: true, value: { changed: 0 } },
    'space/snapshot': host.api.snapshot, 'space/readBody': host.api.readBody, 'space/visitPage': visit,
    'space/cite': host.api.cite, 'space/setCursor': host.api.setCursor,
  } })

  const { container } = await start()
  if (container === undefined) throw new Error('The Web shell did not mount')
  const web = within(container)
  const sidebar = await web.findByRole('navigation', { name: en['nav.label'] }, { timeout: 5000 })
  const row = await within(sidebar).findByRole('button', { name: target.page.title }, { timeout: 5000 })
  expect(row.getAttribute('aria-current')).toBeNull()
  fireEvent.click(row)

  await expect.poll(() => row.getAttribute('aria-current'), { timeout: 5000 }).toBe('page')
  expect(await web.findByText('The field readings are retained.', {}, { timeout: 5000 })).toBeDefined()
  expect(visit).toHaveBeenCalledExactlyOnceWith({ pageId: target.page.id, principalId: 'owner' })
}, 60_000)
