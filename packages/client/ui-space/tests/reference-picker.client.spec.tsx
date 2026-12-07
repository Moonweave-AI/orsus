// @vitest-environment jsdom
/** Reference pickers browse real files and preserve explicit insertion and cancellation. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import WorkspaceRegistry from '@moonweaveai/cantilune-workspace'
import * as Persistence from '@moonweaveai/cantilune-session-persistence-jsonl'
import { contentReferenceLink, parseContentReferenceLink } from '@moonweaveai/cantilune-space/references'
import type { SpaceReferenceCandidate } from '@moonweaveai/cantilune-api-space-controller/types'
import { SpaceReferenceBrowser } from '../src/client/SpaceReferenceBrowser.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import { en } from '../src/client/locales.ts'
import { api } from './space-api.ts'

const disposers: (() => Promise<void>)[] = []
afterEach(async () => { cleanup(); for (const dispose of disposers.splice(0).reverse()) await dispose() })

it('inserts a real file leaf without requesting a directory listing and cancels without inserting', async () => {
  const host = await api(); disposers.push(host.dispose)
  const root = await mkdtemp(join(tmpdir(), 'cantilune-reference-leaf-'))
  disposers.unshift(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'project')
  await mkdir(join(directory, '说明'), { recursive: true })
  await writeFile(join(directory, '说明', '指南.md'), '# Project instructions\n')
  await host.ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await host.ctx.plugin(WorkspaceRegistry)
  const controller = host.ctx.spaceController, store = new SpaceScreenStore(host.api)
  await store.createSpace('File leaf')
  const spaceId = store.getSnapshot().spaceId!
  const project = await host.ctx.workspaceRegistry.create(directory, 'Project')
  const { mount } = await controller.attachMount({ spaceId, directoryWorkspaceId: project.id, label: 'Project' })
  const parent = { type: 'project' as const, spaceId, mountId: mount.id, path: '说明', kind: 'directory' as const }
  const result = await controller.referenceCandidates({ actorId: 'owner', query: '', parent })
  const file = result.candidates.find(item => item.label === '指南.md')!
  expect(parseContentReferenceLink(file.url)).toMatchObject({ kind: 'file', path: '说明/指南.md' })
  let requests = 0
  const inserted: SpaceReferenceCandidate[] = []
  function Picker() {
    const [open, setOpen] = useState(true)
    return <>
      <button type="button" onClick={() => { setOpen(true) }}>Open reference picker</button>
      {!open ? null : <SpaceReferenceBrowser initial={file} rect={new DOMRect(80, 80, 10, 20)}
        t={key => en[key]} onClose={() => { setOpen(false) }}
        load={(query, target, beforeSeq) => {
          requests += 1
          return controller.referenceCandidates({ actorId: 'owner', query,
            ...(target === undefined ? {} : { parent: target }), ...(beforeSeq === undefined ? {} : { beforeSeq }) })
        }} onInsert={(item) => { inserted.push(item); setOpen(false) }} />}
    </>
  }
  render(<Picker />)
  const choose = await screen.findByRole('menuitem', { name: en['reference.choose'] })
  expect(requests).toBe(0)
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(choose)
  expect(inserted).toEqual([file])
  expect(inserted[0]!.url).toBe(contentReferenceLink({ ...parent, path: '说明/指南.md', kind: 'file' }))
  fireEvent.click(screen.getByRole('button', { name: 'Open reference picker' }))
  const input = await screen.findByRole('textbox', { name: en['reference.search'] })
  fireEvent.change(input, { target: { value: '中文输入' } })
  fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
  expect(screen.getByRole('textbox', { name: en['reference.search'] })).toBeTruthy()
  fireEvent.keyDown(input, { key: 'Escape' })
  await waitFor(() => { expect(screen.queryByRole('textbox', { name: en['reference.search'] })).toBeNull() })
  expect(inserted).toEqual([file])
  expect(requests).toBe(0)
})
