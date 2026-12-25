/** Real Chromium selection and keyboard behavior for the production inline document editor. */
import { join } from 'node:path'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import * as Sqlite from '@moonweaveai/orsus-storage-sqlite'
import * as Domain from '@moonweaveai/orsus-storage-domain'
import SpaceRegistry from '@moonweaveai/orsus-space'
import DataTree from '@moonweaveai/orsus-data-tree'
import ProjectGraph from '@moonweaveai/orsus-project-graph'
import WorkspaceRegistry from '@moonweaveai/orsus-workspace'
import * as Persistence from '@moonweaveai/orsus-session-persistence-jsonl'
import SpaceController from '@moonweaveai/orsus-api-space-controller'
import { contentReferenceLink, parseContentReferenceLink } from '@moonweaveai/orsus-space/references'
import SessionStore, { SessionId } from '@moonweaveai/orsus-session'
import AgentRegistry from '@moonweaveai/orsus-agent'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import * as SessionTurnOutline from '@moonweaveai/orsus-session-turn-outline'
import { titleProjectionDefinition } from '@moonweaveai/orsus-session-title'
import { createSessionTestController } from '../../../packages/api/session-controller/tests/test-remote.ts'
import { freezeMessage, MessageId } from '@moonweaveai/orsus-llm'
import { build } from 'vite'
import { chromium } from 'playwright'
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { REPO_ROOT, newEnglishPage } from './support.ts'

/** Invoke the browser fixture's production-store refresh without importing Host globals. */
function refreshDocument(): Promise<void> {
  const target: Window & { refreshDocument?: () => Promise<void> } = window
  if (target.refreshDocument === undefined) throw new Error('the document fixture has not mounted')
  return target.refreshDocument()
}

/** Compile the production editor and store; browser calls reach the real SQLite-backed controller. */
async function compileEditor(project = false): Promise<{ script: string; css: string }> {
  const source = (file: string): string =>
    JSON.stringify(join(REPO_ROOT, 'packages/client', file).replaceAll('\\', '/'))
  const entry = join(REPO_ROOT, 'apps/web/space-document-editing-fixture.tsx').replaceAll('\\', '/')
  const code = project ? `
    import React, { useState, useSyncExternalStore } from 'react'
    import { createRoot } from 'react-dom/client'
    import { SpaceProjectWorkbench } from ${source('ui-space/src/client/SpaceProjectWorkbench.tsx')}
    import { SpaceSidebar } from ${source('ui-space/src/client/SpaceSidebar.tsx')}
    import { SpaceProjectTree } from ${source('ui-space/src/client/SpaceProjectTree.tsx')}
    import { SidebarRoot } from ${source('ui-sidebar/src/client/SidebarRoot.tsx')}
    import { en as sidebarLabels } from ${source('ui-sidebar/src/client/locales.ts')}
    import css from ${source('ui-space/src/client/SpacePage.module.css')}
    import { SpaceScreenStore } from ${source('ui-space/src/client/store.ts')}
    import { createSpaceActions } from ${source('ui-space/src/client/space-actions.ts')}
    import { en } from ${source('ui-space/src/client/locales.ts')}
    import { SpreadsheetContent } from ${source('ui-sidebar-documentpreview/src/client/excel/LazyExcelBody.tsx')}
    import { en as excel } from ${source('ui-sidebar-documentpreview/src/client/excel/locales.ts')}
    import { Config } from ${source('ui-sidebar-documentpreview/src/config.ts')}
    import ${source('web/src/base.css')}
    import ${source('ui-theme/src/styles/tokens.css')}
    import ${source('ui-theme/src/styles/base.css')}
    import ${source('ui-theme/src/styles/design-platform.css')}
    import ${source('ui-theme/src/styles/shiki.css')}
    const store = new SpaceScreenStore({
      listSpaces: window.spaceListSpaces, watchMount: window.spaceWatchMount,
      snapshot: window.spaceSnapshot, project: window.spaceProject, bindings: window.spaceBindings,
      browseProject: window.spaceBrowseProject, readProject: window.spaceReadProject, saveProject: window.spaceSaveProject,
    })
    const actions = createSpaceActions(store)
    const t = (key, values) => Object.entries(values ?? {}).reduce((text, [key,value]) => text.replaceAll('{'+key+'}',value), en[key])
    const unavailable = () => { throw new Error('This source-editing fixture does not exercise workspace management') }
    const useSpace = (selector) => selector(useSyncExternalStore(callback => store.subscribe(callback), () => store.getSnapshot()))
    function Workbench() {
      const [collapsed, setCollapsed] = useState(false)
      const screen = useSpace(value => value)
      return <div className={css.shell}><SidebarRoot collapsed={collapsed} width={240}
        toggleSidebar={() => { setCollapsed(value => !value) }} startSession={unavailable} selectPanel={unavailable}
        usePanels={selector => selector([])} useShortcuts={selector => selector([])}
        useFoldedGroups={selector => selector([])} setGroupFolded={unavailable} usePanelInfo={selector => selector({activePanelId:'space'})}
        t={key => sidebarLabels[key] ?? key} renderSlot={(name, props, options) => name === 'sidebar.navigation'
          ? <><SpaceSidebar {...props} useSpace={useSpace} actions={actions} t={t}
            useSpaceTree={selector => selector({ open: true, closedBranches: [] })} setSpaceTreeOpen={unavailable} setSpaceBranchOpen={unavailable}
            navigate={destination => { store.navigate(destination) }} openPage={id => { void actions.selectPage(id) }} />
            {props.wide && <SpaceProjectTree screen={screen} actions={actions} t={t} active onOpen={() => {}} onManage={unavailable} />}</>
          : options?.fallback ?? null} />
        <main className={css.main}><header className={css.toolbar}>{screen.spaces.find(space => space.id === screen.spaceId)?.title}</header>
        <div className={css.viewport} data-project="true"><SpaceProjectWorkbench screen={screen} actions={actions} t={t}
        renderFactorySlot={(name, props) => {
          if (name !== 'document.spreadsheet') throw new Error('Unexpected factory '+name)
          return <SpreadsheetContent {...props} limits={Config({}).excel} t={key => excel[key]} />
        }} /></div></main></div>
    }
    void store.refresh()
    createRoot(document.getElementById('root')).render(<Workbench />)
  ` : `
    import React, { useState, useSyncExternalStore } from 'react'
    import { createRoot } from 'react-dom/client'
    import { SpaceDocumentEditor } from ${source('ui-space/src/client/SpaceDocumentEditor.tsx')}
    import ${source('web/src/base.css')}
    import { SpaceDocumentBlock } from ${source('ui-space/src/client/SpaceDocumentBlocks.tsx')}
    import { parseContentReferenceLink } from '@moonweaveai/orsus-space/references'
    import { parseProjectLink, projectLink, projectScope } from ${source('ui-space/src/client/project.ts')}
    import { SpaceScreenStore } from ${source('ui-space/src/client/store.ts')}
    import { createSpaceActions } from ${source('ui-space/src/client/space-actions.ts')}
    import { en } from ${source('ui-space/src/client/locales.ts')}
    import ${source('ui-theme/src/styles/tokens.css')}
    import ${source('ui-theme/src/styles/base.css')}
    import ${source('ui-theme/src/styles/design-platform.css')}
    import ${source('ui-theme/src/styles/shiki.css')}
    const store = new SpaceScreenStore({
      listSpaces: window.spaceListSpaces, watchMount: window.spaceWatchMount,
      snapshot: window.spaceSnapshot, project: window.spaceProject, bindings: window.spaceBindings,
      readBody: window.spaceReadBody, setDirty: window.spaceSetDirty, visitPage: window.spaceVisitPage, cite: window.spaceCite, setCursor: window.spaceSetCursor,
      browseProject: window.spaceBrowseProject, readProject: window.spaceReadProject,
      editBlocks: window.spaceEditBlocks, saveText: window.spaceSaveText,
    })
    const actions = createSpaceActions(store)
    const t = key => en[key]
    const loadContentReferences = window.spaceReferenceCandidates === undefined ? undefined : async (query, parent, beforeSeq) => {
      const result = await window.spaceReferenceCandidates({actorId:'owner',query,parent,beforeSeq})
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    }
    const resolveContentReference = window.spaceResolveContentReference === undefined ? undefined : async (reference, signal) => {
      signal?.throwIfAborted()
      const result = await window.spaceResolveContentReference({actorId:'owner',reference})
      signal?.throwIfAborted()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    }
    window.refreshDocument = () => store.refresh()
    let originalPageId = null
    window.restoreDocument = () => store.selectPage(originalPageId)
    function Document() {
      const [openedProject, setOpenedProject] = useState(null)
      const [openedReference, setOpenedReference] = useState(null)
      const screen = useSyncExternalStore(callback => store.subscribe(callback), () => store.getSnapshot())
      const onOpenReference = async url => {
        const projectTarget = parseProjectLink(url)
        const reference = parseContentReferenceLink(url) ?? (projectTarget === null ? null : {type:'project',...projectTarget})
        if (reference === null) throw new Error('Invalid fixture reference')
        if (reference.type === 'project') {
          const {type, ...project} = reference
          setOpenedProject(project)
          if (project.kind === 'directory') await store.projects.browseProject(project.mountId,project.path)
          else { await store.projects.browseProject(project.mountId,project.path.split('/').slice(0,-1).join('/')); await store.projects.openProjectFile(project.mountId,project.path) }
        }
        if (resolveContentReference === undefined) return
        const resolved = await resolveContentReference(reference)
        if (resolved.kind !== 'session') await store.navigateReference(resolved)
        setOpenedReference({ url, kind: resolved.kind, reference: resolved.reference })
      }
      const referenceProps = { loadContentReferences, resolveContentReference, onOpenReference,
        referenceIdentities: screen.snapshot?.agents.map(member => ({ pageId:member.pageId, sessionId:member.sessionId,
          name:member.name, responsibility:member.duty, icon:null })),
        referenceRevisions: Object.fromEntries((screen.snapshot?.pages ?? []).map(item => [item.id,item.headRevisionId])),
      }
      const page = screen.snapshot?.pages.find(page => page.id === screen.pageId)
      const revision = screen.snapshot?.revisions.find(revision => revision.id === page?.headRevisionId)
      if (page !== undefined && originalPageId === null) originalPageId = page.id
      if (page === undefined || screen.body?.kind !== 'text') return <output data-load-error>{JSON.stringify({ pageId: screen.pageId, body: screen.body?.kind, error: screen.error })}</output>
      return <main><SpaceDocumentEditor pageId={page.id} revisionId={page.headRevisionId}
        text={screen.body.text} blocks={revision?.blocks ?? []} locked={false}
        draft={screen.documentDrafts[page.id]} t={t} {...referenceProps}
        projectReferences={screen.snapshot.mounts.map(mount => ({ label: mount.label, url: projectLink(screen.spaceId, mount.id) }))}
        projectDirectories={screen.projectWorkspaces?.[projectScope(screen.spaceId, screen.actorId)]?.directories}
        onBrowseProject={actions.reloadProjectDirectory}
        onOpenProject={reference => {
          setOpenedProject(reference)
          if (reference.kind === 'directory' || reference.path === '') void store.projects.browseProject(reference.mountId,reference.path)
          else { void store.projects.browseProject(reference.mountId,reference.path.split('/').slice(0,-1).join('/')); void store.projects.openProjectFile(reference.mountId,reference.path) }
        }}
        renderEmbed={(block, onChange) => <SpaceDocumentBlock block={block} onChange={onChange}
          pages={screen.snapshot.pages} agents={screen.snapshot.agents} revisions={screen.snapshot.revisions} locked={false} t={t} {...referenceProps}
          onOpen={() => { throw new Error('No navigation requested') }}
          onRun={() => { throw new Error('No execution requested') }} />}
        onChange={(text, blocks, base) => { void store.saveDocument(page.id, text, blocks, base) }}
        onRetry={() => { void store.retryDocument(page.id) }} onDiscard={() => store.discardDocumentDraft(page.id)}
        onComment={() => { throw new Error('No comment was requested') }} colors={[]}
        onCreatePage={async () => { throw new Error('No linked page creation was requested') }}
        onColor={() => { throw new Error('No color command was requested') }} />
        <output data-document>{JSON.stringify(revision?.blocks ?? [])}</output>
        <output data-draft>{screen.documentDrafts[page.id]?.status ?? ''}</output>
        <output data-error>{screen.error}</output>
        <output data-selected-page>{page.id}</output>
        <output data-reference-navigation>{JSON.stringify(screen.contentNavigation)}</output>
        <output data-open-reference>{JSON.stringify(openedReference)}</output>
        <output data-open-project>{JSON.stringify(openedProject)}</output>
        <output data-project-state>{JSON.stringify(screen.projectWorkspaces?.[projectScope(screen.spaceId, screen.actorId)])}</output>
      </main>
    }
    void store.refresh()
    createRoot(document.getElementById('root')).render(<Document />)
  `
  const result = await build({
    configFile: false,
    root: join(REPO_ROOT, 'apps/web'),
    logLevel: 'error',
    resolve: { alias: { '@moonweaveai/orsus-space/references': join(REPO_ROOT, 'packages/workspace/space/src/references.ts') } },
    plugins: [
      {
        name: 'space-project-parser-worker',
        enforce: 'pre',
        resolveId(id) { return id === './worker.ts?raw' ? '\0project-parser-worker' : null },
        async load(id) {
          if (id !== '\0project-parser-worker') return null
          const worker = await build({ configFile: false, logLevel: 'error',
            define: { 'process.env.NODE_ENV': JSON.stringify('production') },
            build: { write: false, minify: false, lib: {
              entry: join(REPO_ROOT, 'packages/client/ui-sidebar-documentpreview/src/client/excel/worker.ts'),
              name: 'ProjectSpreadsheetWorker', formats: ['iife'],
            } },
          })
          if ('on' in worker) throw new Error('Unexpected watched parser build')
          const chunks = (Array.isArray(worker) ? worker : [worker]).flatMap(output => output.output)
          return `export default ${JSON.stringify(chunks.flatMap(chunk => chunk.type === 'chunk' ? [chunk.code] : []).join('\n'))}`
        },
      },
      {
        name: 'space-document-editing-fixture',
        resolveId(id) {
          if (id === entry) return entry
        },
        load(id) {
          if (id === entry) return code
        },
      },
    ],
    esbuild: { jsx: 'automatic', jsxDev: false },
    define: { 'process.env.NODE_ENV': JSON.stringify('production'), 'process.env.ORSUS_CLIENT_VERSION': 'undefined',
      'process.env.ORSUS_CLIENT_COMMIT_HASH': 'undefined', 'process.env.ORSUS_CLIENT_GIT_DIRTY': 'undefined' },
    build: { write: false, minify: false, lib: { entry, name: 'SpaceDocumentEditingFixture', formats: ['iife'] } },
  })
  if ('on' in result) throw new Error('Expected an in-memory build')
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(bundle => bundle.output)
  return {
    script: outputs.flatMap(output => (output.type === 'chunk' ? [output.code] : [])).join('\n'),
    css: outputs
      .flatMap(output =>
        output.type === 'asset' && output.fileName.endsWith('.css')
          ? [typeof output.source === 'string' ? output.source : new TextDecoder().decode(output.source)]
          : [],
      )
      .join('\n'),
  }
}

describe('inline document selection in Chromium', () => {
  let fixture: Awaited<ReturnType<typeof compileEditor>>
  beforeAll(async () => {
    fixture = await compileEditor()
  })

  // The `SpaceProjectWorkbench` Files page this case mounts is removed; `client-ui-files` owns Files.
  it.skip('edits mounted sources across retained tabs and previews CSV and images without creating pages', async () => {
    const built = await compileEditor(true)
    const browser = await chromium.launch({ headless: true })
    onTestFinished(() => browser.close())
    const page = await newEnglishPage(browser)
    await page.setViewportSize({ width: 1280, height: 900 })
    const errors: string[] = []
    page.on('pageerror', (error) => { errors.push(error.message) })
    const directory = await mkdtemp(join(tmpdir(), 'orsus-project-browser-'))
    const folder = join(directory, 'project')
    await mkdir(join(folder, 'src'), { recursive: true })
    const sourceEndings = [
      { name: '.gitattributes', text: '* text=auto\r\n*.bat text eol=crlf\r\n*.md text eol=lf\r\n' },
      { name: 'mixed.txt', text: 'first\r\nsecond\nthird\r\n' },
    ]
    await Promise.all([
      ...sourceEndings.map(file => writeFile(join(folder, file.name), file.text)),
      writeFile(join(folder, 'src/main.ts'), 'export const total = 18\n'),
      writeFile(join(folder, 'README.md'), '# Project overview\n\nReal mounted source.'),
      writeFile(join(folder, 'budget.csv'), 'Item,Amount\nPaper,18\nInk,7\n'),
      writeFile(join(folder, 'removed.txt'), 'Available when the directory was loaded'),
      copyFile(join(REPO_ROOT, 'snapshots/session/read-image/workspace/red.png'), join(folder, 'red.png')),
    ])
    await page.setContent('<h1>Project PDF evidence</h1>')
    await page.pdf({ path: join(folder, 'document.pdf') })
    const recording = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 160; canvas.height = 90
      const context = canvas.getContext('2d')
      if (context === null) throw new Error('Canvas unavailable')
      const stream = canvas.captureStream(30)
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' })
      const chunks: Blob[] = []
      recorder.ondataavailable = (event) => { chunks.push(event.data) }
      const stopped = new Promise<void>((resolve) => { recorder.onstop = () => { resolve() } })
      recorder.start()
      for (let frame = 0; frame < 8; frame++) {
        context.fillStyle = frame % 2 === 0 ? 'blue' : 'green'
        context.fillRect(0, 0, canvas.width, canvas.height)
        await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
      }
      recorder.stop()
      await stopped
      stream.getTracks().forEach((track) => { track.stop() })
      return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()))
    })
    await writeFile(join(folder, 'clip.webm'), Uint8Array.from(recording))
    // A real mono PCM WAV containing one tenth of a second of silence.
    const wave = Buffer.alloc(44 + 1600)
    wave.write('RIFF', 0); wave.writeUInt32LE(wave.length - 8, 4); wave.write('WAVEfmt ', 8)
    wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22)
    wave.writeUInt32LE(8000, 24); wave.writeUInt32LE(16000, 28); wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34)
    wave.write('data', 36); wave.writeUInt32LE(1600, 40)
    await writeFile(join(folder, 'silence.wav'), wave)
    const ctx = new Context()
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      await rm(directory, { recursive: true, force: true })
      expect(errors).toEqual([])
    })
    await ctx.plugin(Storage)
    await ctx.plugin(Sqlite, { path: join(directory, 'ledger.sqlite'), journalMode: 'wal' })
    await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
    await ctx.plugin(Persistence, { root: join(directory, 'sessions'), compression: 'none' })
    await ctx.plugin(WorkspaceRegistry)
    await ctx.plugin(SpaceRegistry)
    await ctx.plugin(DataTree)
    await ctx.plugin(ProjectGraph)
    const controller = new SpaceController(ctx)
    const { space } = await controller.createSpace({ title: 'Project browser verification' })
    const workspace = await ctx.workspaceRegistry.create(folder, 'Source project')
    await controller.attachMount({ spaceId: space.id, directoryWorkspaceId: workspace.id, label: 'Source project' })
    const pageIds = ctx.spaceRegistry.snapshot(space.id).pages.map(item => item.id)
    const bridge = <Request, Result>(action: (request: Request) => Result) => async (request: Request) => {
      try { return { ok: true, value: await action(request) } }
      catch (error) { return { ok: false, error: { code: 'gateway/internal', message: String(error), details: {} } } }
    }
    await Promise.all([
      page.exposeFunction('spaceListSpaces', bridge((request: Parameters<SpaceController['listSpaces']>[0]) => controller.listSpaces(request))),
      page.exposeFunction('spaceWatchMount', bridge((request: Parameters<SpaceController['watchMount']>[0]) => controller.watchMount(request))),
      page.exposeFunction('spaceSnapshot', bridge((request: Parameters<SpaceController['snapshot']>[0]) => controller.snapshot(request))),
      page.exposeFunction('spaceProject', bridge((request: Parameters<SpaceController['project']>[0]) => controller.project(request))),
      page.exposeFunction('spaceBindings', bridge(() => controller.bindings({ actorId: 'owner' }))),
      page.exposeFunction('spaceBrowseProject', bridge((request: Parameters<SpaceController['browseProject']>[0]) => controller.browseProject(request))),
      page.exposeFunction('spaceReadProject', bridge((request: Parameters<SpaceController['readProject']>[0]) => controller.readProject(request))),
      page.exposeFunction('spaceSaveProject', bridge((request: Parameters<SpaceController['saveProject']>[0]) => controller.saveProject(request))),
    ])
    await page.setContent('<!doctype html><html><head><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div></body></html>')
    await page.addStyleTag({ content: built.css })
    await page.addScriptTag({ content: built.script })
    const tree = page.getByRole('tree', { name: 'Project explorer', exact: true })
    const openTreeItem = async (name: string): Promise<void> => {
      await tree.getByRole('treeitem', { name, exact: true }).locator(':scope > div').click()
    }
    await openTreeItem('Source project')
    for (const file of sourceEndings) {
      await openTreeItem(file.name)
      const input = page.getByRole('textbox', { name: file.name, exact: true })
      await expect.poll(() => input.textContent()).toContain(file.text.split('\r\n')[0])
      await page.getByRole('button', { name: `Close ${file.name}`, exact: true }).click()
      await expect.poll(() => input.count()).toBe(0)
      expect(await page.getByRole('dialog').count()).toBe(0)
      expect(await readFile(join(folder, file.name), 'utf8')).toBe(file.text)
      await openTreeItem(file.name)
      await input.focus()
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.type('!')
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
      await expect.poll(() => readFile(join(folder, file.name), 'utf8')).toBe(`!${file.text}`)
      await page.getByRole('button', { name: `Close ${file.name}`, exact: true }).click()
      await expect.poll(() => input.count()).toBe(0)
      expect(await page.getByRole('dialog').count()).toBe(0)
    }
    await openTreeItem('src')
    await openTreeItem('main.ts')
    const source = page.getByRole('textbox', { name: 'main.ts', exact: true })
    await expect.poll(() => source.textContent()).toContain('export const total = 18')
    await page.getByRole('button', { name: 'Close src/main.ts', exact: true }).click()
    await expect.poll(() => page.getByRole('tab', { name: / \/ src\/main\.ts$/ }).count()).toBe(0)
    expect(await page.getByRole('dialog').count()).toBe(0)
    await openTreeItem('main.ts')
    await expect.poll(() => source.textContent()).toContain('export const total = 18')
    await source.focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
    await page.keyboard.press('Backspace')
    await page.keyboard.type('export const total = 25')
    await page.keyboard.press('Enter')
    await expect.poll(() => source.textContent()).toContain('export const total = 25')
    expect(await source.locator('code').count()).toBe(1)
    await openTreeItem('README.md')
    expect(await tree.getByRole('treeitem', { name: 'src', exact: true }).getAttribute('aria-expanded')).toBe('true')
    expect(await tree.getByRole('treeitem', { name: 'main.ts', exact: true }).isVisible()).toBe(true)
    await page.getByRole('heading', { name: 'Project overview', exact: true }).waitFor()
    await page.getByRole('tab', { name: 'main.ts', exact: false }).click()
    await expect.poll(() => source.textContent()).toContain('export const total = 25')
    expect(await page.getByRole('button', { name: 'Save source file', exact: true }).count()).toBe(0)
    await page.getByRole('button', { name: 'Close src/main.ts', exact: true }).click()
    const closeDialog = page.getByRole('dialog', { name: 'Save changes to main.ts?', exact: true })
    await closeDialog.waitFor()
    await closeDialog.getByRole('button', { name: 'Cancel', exact: true }).last().click()
    expect(await page.getByRole('tab', { name: / \/ src\/main\.ts$/ }).count()).toBe(1)
    await source.focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
    await expect.poll(() => readFile(join(folder, 'src/main.ts'), 'utf8')).toBe('export const total = 25\n')
    await page.screenshot({ path: '/tmp/orsus-project-code-browser.png', fullPage: true })
    await openTreeItem('budget.csv')
    await page.locator('[data-excel-preview] canvas').first().waitFor({ timeout: 10000 })
    expect(await page.getByRole('tab').count()).toBe(3)
    await page.screenshot({ path: '/tmp/orsus-project-csv-browser.png', fullPage: true })
    await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(await page.locator('main').getByRole('tree').count()).toBe(0)
    expect(await page.locator('main [data-project] > section').evaluate((element) => {
      const style = getComputedStyle(element)
      return [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth]
    })).toEqual(['0px', '0px', '0px', '0px'])
    await page.screenshot({ path: '/tmp/orsus-project-narrow-browser.png', fullPage: true })
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click()
    await openTreeItem('red.png')
    const image = page.getByRole('img', { name: 'red.png', exact: true })
    await expect.poll(() => image.evaluate(element =>
      element instanceof HTMLImageElement && element.complete && element.naturalWidth > 0)).toBe(true)
    expect(await image.getAttribute('src')).toBe(`data:image/png;base64,${(await readFile(join(folder, 'red.png'))).toString('base64')}`)
    await openTreeItem('document.pdf')
    expect(await page.locator('iframe[title="document.pdf"]').getAttribute('src'))
      .toBe(`data:application/pdf;base64,${(await readFile(join(folder, 'document.pdf'))).toString('base64')}`)
    for (const [name, selector] of [['clip.webm', 'video'], ['silence.wav', 'audio']] as const) {
      await openTreeItem(name)
      const media = page.locator(selector)
      await expect.poll(() => media.evaluate(element => element instanceof HTMLMediaElement && element.readyState >= 1)).toBe(true)
      expect(await media.getAttribute('controls')).not.toBeNull()
      expect(await media.getAttribute('src')).toContain((await readFile(join(folder, name))).toString('base64'))
    }
    await page.screenshot({ path: '/tmp/orsus-project-media-browser.png', fullPage: true })
    await rm(join(folder, 'removed.txt'))
    await openTreeItem('removed.txt')
    await page.getByRole('alert').waitFor()
    expect(await page.getByRole('tab', { name: / \/ silence\.wav$/ }).getAttribute('aria-selected')).toBe('true')
    expect(await page.locator('audio').isVisible()).toBe(true)
    await page.getByRole('tab', { name: / \/ src\/main\.ts$/ }).click()
    await expect.poll(() => page.getByRole('alert').count()).toBe(0)
    await expect.poll(() => source.textContent()).toContain('export const total = 25')
    const replaceSource = async (text: string): Promise<void> => {
      await source.focus()
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
      await page.keyboard.press('Backspace')
      await page.keyboard.type(text)
      await expect.poll(() => source.textContent()).toContain(text)
    }
    await replaceSource('export const total = 26')
    await page.getByRole('button', { name: 'Close src/main.ts', exact: true }).click()
    await closeDialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(() => page.getByRole('tab', { name: / \/ src\/main\.ts$/ }).count()).toBe(0)
    expect(await readFile(join(folder, 'src/main.ts'), 'utf8')).toBe('export const total = 26')
    await openTreeItem('main.ts')
    await replaceSource('export const total = 27')
    await writeFile(join(folder, 'src/main.ts'), 'export const total = 30')
    await page.getByRole('button', { name: 'Close src/main.ts', exact: true }).click()
    await closeDialog.getByRole('button', { name: 'Save', exact: true }).click()
    await closeDialog.getByRole('alert').waitFor()
    expect(await source.textContent()).toContain('export const total = 27')
    const bounds = await closeDialog.boundingBox()
    expect(bounds).not.toBeNull()
    expect(Math.abs(bounds!.x + bounds!.width / 2 - 640)).toBeLessThan(2)
    await closeDialog.evaluate(async (element) => {
      await Promise.all(element.getAnimations().map(animation => animation.finished))
    })
    expect(await closeDialog.evaluate(element => getComputedStyle(element).opacity)).toBe('1')
    expect(await closeDialog.getByRole('button', { name: 'Save', exact: true }).evaluate(element => getComputedStyle(element).backgroundColor))
      .not.toBe('rgba(0, 0, 0, 0)')
    await page.screenshot({ path: '/tmp/orsus-project-close-dialog-browser.png', fullPage: true, animations: 'disabled' })
    await closeDialog.getByRole('button', { name: 'Don’t save', exact: true }).click()
    await expect.poll(() => page.getByRole('tab', { name: / \/ src\/main\.ts$/ }).count()).toBe(0)
    expect(await readFile(join(folder, 'src/main.ts'), 'utf8')).toBe('export const total = 30')
    for (const name of ['README.md', 'budget.csv', 'red.png', 'document.pdf', 'clip.webm', 'silence.wav']) {
      await page.getByRole('button', { name: `Close ${name}`, exact: true }).click()
      expect(await page.getByRole('dialog').count()).toBe(0)
    }
    expect(await page.getByRole('tab').count()).toBe(0)
    expect(errors).toEqual([])
    expect(ctx.spaceRegistry.snapshot(space.id).pages.map(item => item.id)).toEqual(pageIds)
  })

  it.each(['keyboard', 'composition', 'table', 'project', 'references', 'long', 'controls', 'diagrams'] as const)('preserves document edits and navigation through SQLite saves with %s input', async (input) => {
    const browser = await chromium.launch({ headless: true })
    onTestFinished(() => browser.close())
    const page = await newEnglishPage(browser)
    const errors: string[] = []
    page.on('pageerror', (error) => {
      errors.push(error.message)
    })
    onTestFinished(() => {
      expect(errors).toEqual([])
    })
    const directory = await mkdtemp(join(tmpdir(), 'orsus-editor-browser-'))
    const ctx = new Context()
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      await rm(directory, { recursive: true, force: true })
    })
    await ctx.plugin(Storage)
    await ctx.plugin(Sqlite, { path: join(directory, 'ledger.sqlite'), journalMode: 'wal' })
    await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
    await ctx.plugin(SpaceRegistry)
    await ctx.plugin(DataTree)
    await ctx.plugin(ProjectGraph)
    const controller = new SpaceController(ctx)
    const { space } = await controller.createSpace({ title: 'Editing verification' })
    let projectMountId: string | null = null
    const projectDirectory = join(directory, 'source')
    if (input === 'project' || input === 'references') {
      await ctx.plugin(Persistence, { root: join(directory, 'sessions'), compression: 'none' })
      await ctx.plugin(WorkspaceRegistry)
      await mkdir(join(projectDirectory, '资料', '深入', '最内层'), { recursive: true })
      await writeFile(join(projectDirectory, '资料', '深入', '最内层', '说明.md'), '# 实际文件')
      const workspace = await ctx.workspaceRegistry.create(projectDirectory, 'Workspace project')
      const attached = await controller.attachMount({ spaceId: space.id, directoryWorkspaceId: workspace.id, label: 'Workspace project' })
      projectMountId = attached.mount.id
      if (input === 'references') {
        await mkdir(join(projectDirectory, 'src', 'implementation'), { recursive: true })
        await writeFile(join(projectDirectory, 'src', 'implementation', 'syntax.ts'),
          'export const first = "Beginning of original source"\n' +
          Array.from({ length: 100 }, (_, index) => `export const value${index} = ${index}`).join('\n') +
          '\nexport const final = "End of original source"\n')
      }
    }
    const { page: documentPage } = await controller.createPage({
      spaceId: space.id,
      title: 'Equation document',
      kind: 'content',
      bodyKind: 'prose',
      mediaType: 'text/plain',
      text: input === 'long' ? Array.from({ length: 240 }, (_, index) =>
        `Paragraph ${index + 1}: a realistic document retains **formatted words**, [source links](https://example.org/reference), and independent editable paragraphs.\nA second line belongs to the same paragraph.`).join('\n\n') : '旧第一段\n\n旧第二段',
    })
    if (input === 'references') {
      const legacy = await controller.createPage({ spaceId: space.id, title: 'Design brief', kind: 'content', bodyKind: 'prose',
        mediaType: 'text/markdown', text: '# Original brief\n\nThe durable source remains independent.' })
      await controller.createPage({ spaceId: space.id, title: 'Live notes', kind: 'content', bodyKind: 'prose',
        mediaType: 'text/markdown', text: '# Notes from the beginning\n\nComplete original notes, with **formatting**.' })
      await controller.createPage({ spaceId: space.id, title: 'Review release', kind: 'task', bodyKind: 'prose',
        mediaType: 'text/markdown', text: '# Release review\n\nVerify the original acceptance criteria.' })
      const member = await ctx.spaceRegistry.upsertAgent({ spaceId: space.id, name: 'Research member',
        duty: 'Research original sources and prepare the release review.', instructions: 'Keep source links precise.',
        modelId: 'provider/model', toolPreset: 'read-only', mayOwnTasks: true, avatar: { kind: 'monogram' } })
      await ctx.plugin(SessionStore)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SessionTurnOutline)
      ctx.effect(() => ctx.sessionProjections.register(titleProjectionDefinition))
      createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'test', model: 'test' }), cwd: directory })
      const session = ctx.sessions.create(SessionId('design-discussion'), { meta: { cwd: projectDirectory } })
      session.append('session/title', { title: 'Design discussion', source: { kind: 'user' }, messageSeqs: [] })
      session.append('turn/start', { turn: 1 })
      session.append('user/message', freezeMessage({ id: MessageId('source-question'), role: 'user',
        content: [{ type: 'text', text: 'Where does the original conversation begin?' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      const writer = await ctx.sessionPersistence.create(session.header)
      try { await writer.append(session.snapshotEvents()); await writer.flush() } finally { await writer.close() }
      await ctx.spaceRegistry.bindWorkSet({ spaceId: space.id, aiMemberId: member.id, authorizedBy: 'owner', runId: null,
        sessionId: String(session.id), purpose: 'conversation', readablePageIds: [], writablePageIds: [], searchRootIds: [],
        includeChildren: false, followReferences: false, toolPreset: 'read-only', maxTokens: null, instruction: null })
      await controller.editBlocks({ pageId: documentPage.id, expectedHeadId: documentPage.headRevisionId, authorId: 'owner',
        blocks: [{ id: 'legacy-reference', type: 'paragraph', text: `[@Design brief](${contentReferenceLink({
          type: 'page', spaceId: space.id, pageId: legacy.page.id })})` }, { id: 'ending', type: 'paragraph', text: '' }] })
    }
    if (input === 'controls') await controller.editBlocks({ pageId: documentPage.id,
      expectedHeadId: documentPage.headRevisionId, authorId: 'owner', blocks: [
        { id: 'paragraph', type: 'paragraph', text: 'Select these words near this paragraph.' },
        { id: 'button', type: 'button', label: 'Initial label', action: null },
        { id: 'code', type: 'code', language: 'typescript', text: '{"total":42}' },
        { id: 'empty', type: 'paragraph', text: '' },
      ] })
    if (input === 'diagrams') await controller.editBlocks({ pageId: documentPage.id,
      expectedHeadId: documentPage.headRevisionId, authorId: 'owner', blocks: [
        { id: 'first-mermaid', type: 'code', language: 'mermaid', text: 'flowchart LR\n Alpha --> Beta' },
        { id: 'second-mermaid', type: 'code', language: 'mermaid', text: 'flowchart TB\n Gamma --> Delta' },
        { id: 'echarts-fence', type: 'code', language: 'echarts', text: '{"xAxis":{"type":"category","data":["A","B"]},"yAxis":{},"series":[{"type":"bar","data":[2,4]}]}' },
        { id: 'mermaid-edit', type: 'diagram', format: 'mermaid', source: 'invalid mermaid source', title: 'Editable Mermaid', width: 'full' },
        { id: 'echarts-edit', type: 'diagram', format: 'echarts', source: 'invalid JSON', title: 'Editable ECharts', width: 'full' },
      ] })
    const bridge = <Request, Result>(action: (request: Request) => Result): ((request: Request) => Promise<
      { ok: true; value: Awaited<Result> }
      | { ok: false; error: { code: string; message: string; details: Record<string, never> } }
    >) => async (request) => {
      try {
        return { ok: true, value: await action(request) }
      } catch (error) {
        return { ok: false, error: { code: 'gateway/internal', message: String(error), details: {} } }
      }
    }
    await Promise.all([
      page.exposeFunction('spaceListSpaces', bridge( (request: Parameters<SpaceController['listSpaces']>[0]) =>
        controller.listSpaces(request),
      )),
      page.exposeFunction('spaceWatchMount', bridge( (request: Parameters<SpaceController['watchMount']>[0]) =>
        controller.watchMount(request),
      )),
      page.exposeFunction('spaceSnapshot', bridge( (request: Parameters<SpaceController['snapshot']>[0]) =>
        controller.snapshot(request),
      )),
      page.exposeFunction('spaceProject', bridge( (request: Parameters<SpaceController['project']>[0]) => controller.project(request))),
      page.exposeFunction('spaceBindings', bridge( () => controller.bindings({ actorId: 'owner' }))),
      page.exposeFunction('spaceBrowseProject', bridge((request: Parameters<SpaceController['browseProject']>[0]) => controller.browseProject(request))),
      page.exposeFunction('spaceReadProject', bridge((request: Parameters<SpaceController['readProject']>[0]) => controller.readProject(request))),
      page.exposeFunction('spaceCite', bridge((request: Parameters<SpaceController['cite']>[0]) => controller.cite(request))),
      page.exposeFunction('spaceSetCursor', bridge((request: Parameters<SpaceController['setCursor']>[0]) => controller.setCursor(request))),
      page.exposeFunction('spaceVisitPage', bridge((request: Parameters<SpaceController['visitPage']>[0]) => controller.visitPage(request))),
      page.exposeFunction('spaceReadBody', bridge( (request: Parameters<SpaceController['readBody']>[0]) =>
        controller.readBody(request),
      )),
      page.exposeFunction('spaceSetDirty', bridge( (request: Parameters<SpaceController['setDirty']>[0]) =>
        controller.setDirty(request),
      )),
      page.exposeFunction('spaceEditBlocks', bridge( (request: Parameters<SpaceController['editBlocks']>[0]) =>
        controller.editBlocks(request),
      )),
      page.exposeFunction('spaceSaveText', bridge( (request: Parameters<SpaceController['saveText']>[0]) =>
        controller.saveText(request),
      )),
    ])
    if (input === 'references') await Promise.all([
      page.exposeFunction('spaceReferenceCandidates', bridge((request: Parameters<SpaceController['referenceCandidates']>[0]) => controller.referenceCandidates(request))),
      page.exposeFunction('spaceResolveContentReference', bridge((request: Parameters<SpaceController['resolveContentReference']>[0]) => controller.resolveContentReference(request))),
    ])
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
    await page.addStyleTag({ content: fixture.css })
    await page.addScriptTag({ content: fixture.script })
    const editor = page.getByRole('textbox', { name: 'Write something… Type / to insert a block' })
    const refreshes = new Set<Promise<unknown>>()
    const unsubscribe = ctx.on('space/changed', () => {
      const refresh = page.evaluate(refreshDocument)
      refreshes.add(refresh)
      void refresh.then(
        () => {
          refreshes.delete(refresh)
        },
        (error: unknown) => {
          errors.push(String(error))
          refreshes.delete(refresh)
        },
      )
    })
    onTestFinished(async () => {
      unsubscribe()
      await Promise.all(refreshes)
    })
    if (input === 'references') {
      await page.setViewportSize({ width: 1280, height: 1000 })
      await page.addStyleTag({ content: 'main { max-width: 1000px; margin: 32px auto; padding-inline: 16px } output { display: none }' })
      await editor.waitFor()
      const pageIds = ctx.spaceRegistry.snapshot(space.id).pages.map(item => item.id)
      const references = editor.locator('[data-linked-content]')
      await expect.poll(() => references.count()).toBe(1)
      const savedBlocks = () => ctx.spaceRegistry.listRevisions(documentPage.id).at(-1)?.blocks ?? []
      const setPresentation = async (index: number, label: string): Promise<void> => {
        await references.nth(index).getByRole('button', { name: 'Presentation', exact: true }).click()
        await page.getByRole('menuitem', { name: label, exact: true }).click()
        await expect.poll(() => page.locator('[data-draft]').textContent()).toBe('')
      }
      await setPresentation(0, 'Card')
      await expect.poll(() => savedBlocks()[0]).toMatchObject({ id: 'legacy-reference', type: 'linkedContent', display: 'card' })
      const addMention = async (query: string, projectTarget?: 'folder' | 'file'): Promise<void> => {
        const previous = await references.count()
        await editor.locator(':scope > p').last().click()
        await page.keyboard.press('End')
        await page.keyboard.press('Enter')
        await page.keyboard.type(`@${query}`)
        const option = page.getByRole('option', { name: new RegExp(`^${query}`) })
        await option.click()
        if (projectTarget === undefined) await page.getByRole('menuitem', { name: 'Reference this item', exact: true }).click()
        else {
          await page.getByRole('button', { name: 'Browse content: src', exact: true }).click()
          await page.getByRole('button', { name: 'Browse content: implementation', exact: true }).click()
          if (projectTarget === 'folder') await page.getByRole('menuitem', { name: 'Reference this item', exact: true }).click()
          else await page.getByRole('menuitem', { name: /^syntax\.ts/ }).click()
        }
        await expect.poll(() => references.count()).toBe(previous + 1)
        await expect.poll(() => page.locator('[data-draft]').textContent()).toBe('')
      }
      await addMention('Live notes')
      await addMention('Workspace project', 'folder')
      await addMention('Workspace project', 'file')
      await addMention('Research member')
      await addMention('Design discussion')
      await addMention('Review release')
      await expect.poll(() => savedBlocks().filter(block => block.type === 'linkedContent').length).toBe(7)
      expect(await editor.locator('a[href^="#orsus-"]').count()).toBe(0)
      const sourceTypes = ['Page', 'Page', 'Folder', 'File', 'Member', 'Conversation', 'Task']
      for (let index = 0; index < sourceTypes.length; index++) {
        await setPresentation(index, 'Reference')
        expect((await references.nth(index).boundingBox())?.height).toBeLessThan(70)
        await setPresentation(index, 'Card')
        await expect.poll(() => references.nth(index).locator('header').textContent()).toContain(sourceTypes[index])
        await setPresentation(index, ['Quarter width', 'Third width', 'Half width'][index % 3]!)
        expect(await references.nth(index).getAttribute('data-width')).toBe(['quarter', 'third', 'half'][index % 3])
        const cardBounds = await references.nth(index).boundingBox(), editorBounds = await editor.boundingBox()
        expect(cardBounds).not.toBeNull(); expect(editorBounds).not.toBeNull()
        expect(Math.abs(cardBounds!.width / editorBounds!.width - [1 / 4, 1 / 3, 1 / 2][index % 3]!)).toBeLessThan(0.02)
        await setPresentation(index, 'Full content')
        if (index === 2) {
          await references.nth(index).getByRole('button', { name: 'syntax.ts', exact: true }).waitFor()
        } else if (index === 3) {
          const code = references.nth(index).locator('pre code')
          await code.waitFor()
          await expect.poll(() => code.locator('span[style*="--shiki-"]').count()).toBeGreaterThan(0)
          expect(await code.textContent()).toContain('Beginning of original source')
          expect(await code.textContent()).toContain('End of original source')
          expect(await code.evaluate(element => element.textContent?.trimStart().startsWith('export const first'))).toBe(true)
          const scroll = await references.nth(index).evaluate((root) => {
            const content = [...root.querySelectorAll<HTMLElement>('*')].find(element =>
              element.scrollHeight > element.clientHeight && ['auto', 'scroll'].includes(getComputedStyle(element).overflowY))
            if (content === undefined) return null
            const initial = content.scrollTop
            content.scrollTop = content.scrollHeight
            return { initial, final: content.scrollTop }
          })
          expect(scroll?.initial).toBe(0)
          expect(scroll?.final).toBeGreaterThan(0)
        } else if (index === 5) {
          await expect.poll(() => references.nth(index).textContent()).toContain('Where does the original conversation begin?')
        } else if (index === 4) {
          await expect.poll(() => references.nth(index).textContent()).toContain('Research original sources')
        } else if (index === 6) {
          await expect.poll(() => references.nth(index).textContent()).toContain('Verify the original acceptance criteria')
        }
        await references.nth(index).locator('header > button').first().click()
        const target = savedBlocks().filter(block => block.type === 'linkedContent')[index]
        await expect.poll(async () => {
          const opened = JSON.parse(await page.locator('[data-open-reference]').textContent() ?? 'null') as { url: string } | null
          return opened?.url
        }).toBe(target?.url)
        if (index === 2 || index === 3) {
          await expect.poll(() => page.locator('[data-reference-navigation]').textContent()).toContain('mounts')
          await expect.poll(() => page.locator('[data-project-state]').textContent()).toContain(index === 2 ? 'src/implementation' : 'Beginning of original source')
        } else if (index !== 5) {
          await expect.poll(() => page.locator('[data-reference-navigation]').textContent()).toContain('page')
          const opened = JSON.parse(await page.locator('[data-open-reference]').textContent() ?? '{}') as { reference: { pageId: string } }
          expect(await page.locator('[data-selected-page]').textContent()).toBe(opened.reference.pageId)
        }
        await page.evaluate(async () => {
          const fixtureWindow: Window & { restoreDocument?: () => Promise<void> } = window
          if (fixtureWindow.restoreDocument === undefined) throw new Error('Document navigation is unavailable')
          await fixtureWindow.restoreDocument()
        })
        await expect.poll(() => references.count()).toBe(7)
        await setPresentation(index, index === 3 ? 'Full content' : index < 2 ? 'Card' : 'Reference')
      }
      const evidence = await mkdtemp(join(tmpdir(), 'orsus-reference-evidence-'))
      console.log(JSON.stringify({ operation: 'reference presentation browser evidence', directory: evidence }))
      for (let index = 0; index < sourceTypes.length; index++) await setPresentation(index, 'Card')
      await page.setViewportSize({ width: 1280, height: 1800 })
      await expect.poll(() => references.nth(6).textContent()).toContain('Verify the original acceptance criteria')
      await page.mouse.move(0, 0)
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((dark) => { document.body.toggleAttribute('data-ds-dark-theme', dark) }, theme === 'dark')
        await page.screenshot({ path: join(evidence, `reference-cards-${theme}.png`), fullPage: true, animations: 'disabled' })
      }
      for (let index = 2; index < sourceTypes.length; index++) await setPresentation(index, index === 3 ? 'Full content' : 'Reference')
      const authored = savedBlocks().filter(block => block.type === 'linkedContent')
      expect(authored).toHaveLength(7)
      expect(authored.map((block) => {
        const target = parseContentReferenceLink(block.url)
        const pageKind = target?.type === 'page' ? ctx.spaceRegistry.getPage(target.pageId)?.kind : undefined
        const kind = pageKind === 'content' ? 'page' : pageKind === 'agent' ? 'member' : pageKind
          ?? (target?.type === 'project' ? target.kind === 'directory' ? 'folder' : 'file' : 'conversation')
        return `${kind} | ${block.label} | ${block.display}`
      })).toMatchInlineSnapshot(`
        [
          "page | Design brief | card",
          "page | Live notes | card",
          "folder | implementation | reference",
          "file | syntax.ts | full",
          "member | Research member | reference",
          "conversation | Design discussion | reference",
          "task | Review release | reference",
        ]
      `)
      expect(authored[0]?.id).toBe('legacy-reference')
      expect(authored.map(block => block.width)).toEqual(['quarter', 'third', 'half', 'quarter', 'third', 'half', 'quarter'])
      // Replacing the document would destroy a refresh that is still running in it.
      await Promise.all(refreshes)
      await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
      await page.addStyleTag({ content: fixture.css })
      await page.addStyleTag({ content: 'main { max-width: 1000px; margin: 32px auto; padding-inline: 16px } output { display: none }' })
      await page.addScriptTag({ content: fixture.script })
      await expect.poll(() => references.count()).toBe(7)
      expect(savedBlocks().filter(block => block.type === 'linkedContent')).toEqual(authored)
      await expect.poll(() => references.nth(3).locator('pre code span[style*="--shiki-"]').count()).toBeGreaterThan(0)
      await expect.poll(() => references.nth(4).textContent()).toContain('Research original sources')
      await expect.poll(() => references.nth(6).textContent()).toContain('Verify the original acceptance criteria')
      await page.mouse.move(0, 0)
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((dark) => { document.body.toggleAttribute('data-ds-dark-theme', dark) }, theme === 'dark')
        await page.screenshot({ path: join(evidence, `references-${theme}.png`), fullPage: true, animations: 'disabled' })
      }
      await page.setViewportSize({ width: 390, height: 844 })
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await page.setViewportSize({ width: 390, height: 1800 })
      await expect.poll(() => references.nth(4).textContent()).toContain('Research original sources')
      await expect.poll(() => references.nth(6).textContent()).toContain('Verify the original acceptance criteria')
      await page.screenshot({ path: join(evidence, 'references-narrow.png'), fullPage: true, animations: 'disabled' })
      expect(ctx.spaceRegistry.snapshot(space.id).pages.map(item => item.id)).toEqual(pageIds)
      expect(await page.getByRole('alert').count()).toBe(0)
      return
    }
    if (input === 'diagrams') {
      await page.setViewportSize({ width: 1280, height: 2400 })
      await editor.waitFor()
      const mermaids = page.getByRole('img', { name: 'Mermaid diagram', exact: true })
      expect(await mermaids.count()).toBe(2)
      await mermaids.nth(0).locator('..').locator('svg, [role="alert"]').first().waitFor()
      expect(await mermaids.nth(0).locator('svg').count(), await mermaids.nth(0).locator('..').textContent() ?? undefined).toBe(1)
      await mermaids.nth(0).locator('svg').waitFor()
      await mermaids.nth(1).locator('svg').waitFor()
      expect(await mermaids.nth(0).textContent()).toContain('Alpha')
      expect(await mermaids.nth(0).textContent()).not.toContain('Gamma')
      expect(await mermaids.nth(1).textContent()).toContain('Gamma')
      await page.getByRole('img', { name: 'ECharts chart', exact: true }).locator('canvas').waitFor()
      await expect.poll(() => page.getByRole('alert').count()).toBe(2)
      const sources = page.getByRole('textbox', { name: 'Edit source', exact: true })
      await page.getByText('Edit source', { exact: true }).nth(0).click()
      await sources.nth(0).fill('---\nconfig:\n  flowchart:\n    htmlLabels: true\n---\n%%{init: {"htmlLabels":true,"flowchart":{"htmlLabels":true}}}%%\nflowchart LR\n Recovered --> Mermaid')
      const recovered = page.getByRole('img', { name: 'Editable Mermaid', exact: true })
      await recovered.locator('svg').waitFor()
      expect(await recovered.locator('svg text').allTextContents()).toEqual(expect.arrayContaining(['Recovered', 'Mermaid']))
      expect(await recovered.locator('foreignObject, script, [onload], [onclick], [onerror]').count()).toBe(0)
      await page.getByText('Edit source', { exact: true }).nth(1).click()
      await sources.nth(1).fill('{"series":[{"type":"pie","data":[{"name":"Recovered","value":3}]}]}')
      await page.getByRole('img', { name: 'Editable ECharts', exact: true }).locator('canvas').waitFor()
      await expect.poll(() => page.getByRole('alert').count()).toBe(0)
      const mermaidSource = recovered.locator('..').locator('textarea')
      await mermaidSource.fill('')
      await mermaidSource.pressSequentially('flowchart LR\n Typed --> Source')
      expect(await mermaidSource.inputValue()).toBe('flowchart LR\n Typed --> Source')
      expect(await mermaidSource.evaluate(element => element === document.activeElement && element.closest('details')?.open)).toBe(true)
      await expect.poll(() => recovered.locator('svg text').allTextContents()).toEqual(expect.arrayContaining(['Typed', 'Source']))
      await expect.poll(() => page.locator('[data-draft]').textContent()).toBe('')
      expect(ctx.spaceRegistry.listRevisions(documentPage.id).at(-1)?.blocks.filter(block => block.type === 'code')).toHaveLength(3)
      return
    }
    if (input === 'long') {
      await editor.waitFor()
      expect(await editor.locator(':scope > p').count()).toBe(240)
      const session = await page.context().newCDPSession(page)
      onTestFinished(() => session.detach())
      await session.send('Performance.enable')
      await editor.focus()
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
      const samples: number[] = []
      for (const character of 'abcd') {
        const start = await page.evaluate(() => performance.now())
        await page.keyboard.type(character)
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => { resolve() })))
        samples.push((await page.evaluate(() => performance.now())) - start)
      }
      await expect.poll(() => page.locator('[data-draft]').textContent()).toBe('')
      const metrics = await session.send('Performance.getMetrics')
      const heap = metrics.metrics.find(metric => metric.name === 'JSHeapUsedSize')?.value
      const ordered = [...samples].sort((left, right) => left - right)
      const middle = ordered.slice(Math.floor((ordered.length - 1) / 2), Math.ceil((ordered.length + 1) / 2))
      console.log(JSON.stringify({ operation: 'long document input to next painted frame', paragraphs: 240,
        samples, median: middle.reduce((sum, value) => sum + value, 0) / middle.length, heap }))
      expect(await editor.locator(':scope > p').last().textContent()).toContain('abcd')
      expect(await page.locator('[data-error]').textContent()).toBe('')
      return
    }
    if (input === 'controls') {
      await editor.waitFor()
      await page.addStyleTag({ content: 'main { max-width: 640px; margin: 140px auto 0 }' })
      const paragraph = editor.locator(':scope > p').first()
      await paragraph.click()
      await page.keyboard.press('Home')
      await page.keyboard.press('Shift+End')
      const formatting = page.getByRole('menu').last()
      await formatting.waitFor()
      const paragraphBounds = await paragraph.boundingBox()
      const formattingBounds = await formatting.boundingBox()
      expect(paragraphBounds).not.toBeNull()
      expect(formattingBounds).not.toBeNull()
      expect(formattingBounds!.x).toBeGreaterThanOrEqual(paragraphBounds!.x - 12)
      expect(formattingBounds!.y + formattingBounds!.height).toBeLessThanOrEqual(paragraphBounds!.y + 4)
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Button action', exact: true }).click()
      const label = page.getByRole('textbox', { name: 'Button label', exact: true })
      await label.fill('')
      for (const character of 'Durable label') {
        await page.keyboard.type(character)
        expect(await label.count(), `button field remains mounted after ${character}: ${await editor.textContent()}`).toBe(1)
        expect(await label.evaluate(element => element === document.activeElement), `button field retains focus after ${character}`).toBe(true)
      }
      expect(await label.inputValue()).toBe('Durable label')
      expect(await label.evaluate(element => element === document.activeElement)).toBe(true)
      await expect.poll(() => page.locator('[data-draft]').textContent()).toBe('')
      await page.keyboard.press('Escape')
      await editor.getByRole('button', { name: 'Code language', exact: true }).click()
      const languageSearch = page.getByRole('textbox', { name: 'Code language', exact: true })
      expect(await page.getByRole('menuitem', { name: 'ABAP', exact: true }).count()).toBe(1)
      await languageSearch.fill('JSON')
      await languageSearch.press('Enter')
      const code = editor.locator('code[data-language="json"]')
      await code.waitFor()
      await expect.poll(() => code.locator('span[style*="--shiki-"]').count()).toBeGreaterThan(0)
      const token = code.locator('span[style*="--shiki-token-"]').last()
      const lightColor = await token.evaluate(element => getComputedStyle(element).color)
      expect(lightColor).not.toBe(await code.evaluate(element => getComputedStyle(element).color))
      await page.evaluate(() => { document.body.setAttribute('data-ds-dark-theme', '') })
      const darkColor = await token.evaluate(element => getComputedStyle(element).color)
      expect(darkColor).not.toBe(lightColor)
      expect(darkColor).not.toBe(await code.evaluate(element => getComputedStyle(element).color))
      await page.evaluate(() => { document.body.removeAttribute('data-ds-dark-theme') })
      await expect.poll(() => page.locator('[data-draft]').textContent()).toBe('')
      expect(ctx.spaceRegistry.listRevisions(documentPage.id).at(-1)?.blocks.find(block => block.type === 'code'))
        .toEqual({ id: 'code', type: 'code', language: 'json', text: '{"total":42}' })
      await editor.focus()
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
      await page.keyboard.type('---')
      await page.keyboard.press('Enter')
      await editor.locator('hr').waitFor()
      await page.keyboard.type('/')
      const commands = page.getByRole('listbox', { name: 'Slash commands', exact: true })
      await commands.waitFor()
      await page.keyboard.type('hea')
      const commandBounds = await commands.boundingBox()
      expect(commandBounds!.x).toBeGreaterThanOrEqual(paragraphBounds!.x - 12)
      expect(commandBounds!.y).toBeGreaterThan(140)
      await page.keyboard.press('Escape')
      await expect.poll(() => commands.count()).toBe(0)
      await expect.poll(() => page.locator('[data-draft]').textContent()).toBe('')
      expect(await commands.count()).toBe(0)
      expect(ctx.spaceRegistry.listRevisions(documentPage.id).at(-1)?.blocks.map((block) => {
        switch (block.type) {
          case 'button': return { type: block.type, label: block.label }
          case 'code': return { type: block.type, text: block.text, language: block.language }
          case 'paragraph': return { type: block.type, text: block.text }
          default: return { type: block.type }
        }
      })).toMatchInlineSnapshot(`
        [
          {
            "text": "Select these words near this paragraph.",
            "type": "paragraph",
          },
          {
            "label": "Durable label",
            "type": "button",
          },
          {
            "language": "json",
            "text": "{"total":42}",
            "type": "code",
          },
          {
            "type": "divider",
          },
          {
            "text": "/hea",
            "type": "paragraph",
          },
        ]
      `)
      return
    }
    if (input === 'project') {
      const pageIds = ctx.spaceRegistry.snapshot(space.id).pages.map(item => item.id)
      const reference = { spaceId: space.id, mountId: projectMountId, path: '资料/深入/最内层/说明.md', kind: 'file' as const }
      const href = contentReferenceLink({ type: 'project', ...reference })
      await editor.focus()
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
      await page.keyboard.press('Backspace')
      await page.keyboard.type('@Workspace')
      await page.getByRole('option', { name: 'Workspace project', exact: true }).click()
      const search = page.getByRole('textbox', { name: 'Search loaded files and folders', exact: true })
      await search.waitFor()
      expect(await editor.textContent()).toBe('@Workspace')
      await page.getByRole('menuitem', { name: '资料', exact: true }).click()
      await page.getByRole('menuitem', { name: '深入', exact: true }).click()
      await page.getByRole('menuitem', { name: '最内层', exact: true }).click()
      await page.getByRole('menuitem', { name: '说明.md', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Back', exact: true }).click()
      await search.fill('说明')
      await page.getByRole('menuitem', { name: '资料/深入/最内层/说明.md', exact: true }).waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      expect(await page.getByRole('menu').last().evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        return bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight
      })).toBe(true)
      await page.addStyleTag({ content: 'output { display: none }' })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await page.screenshot({ path: '/tmp/orsus-project-mention-narrow.png', fullPage: true })
      await search.press('Enter')
      const link = editor.locator('[data-linked-content] button[title="说明.md"]')
      await link.waitFor()
      expect(ctx.spaceRegistry.listRevisions(documentPage.id).at(-1)?.blocks.find(block => block.type === 'linkedContent')).toMatchObject({ url: href })
      await expect.poll(() => page.locator('[data-draft]').textContent()).toBe('')
      await expect.poll(() => ctx.spaceRegistry.listRevisions(documentPage.id).at(-1)?.blocks.find(block => block.type === 'linkedContent')).toMatchObject({ url: href })
      expect(ctx.spaceRegistry.snapshot(space.id).pages.map(item => item.id)).toEqual(pageIds)
      await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
      await page.addStyleTag({ content: fixture.css })
      await page.addScriptTag({ content: fixture.script })
      await link.waitFor()
      expect(ctx.spaceRegistry.listRevisions(documentPage.id).at(-1)?.blocks.find(block => block.type === 'linkedContent')).toMatchObject({ url: href })
      const originalUrl = page.url()
      await link.click()
      await expect.poll(() => page.locator('[data-open-project]').textContent()).toBe(JSON.stringify(reference))
      await expect.poll(() => page.locator('[data-project-state]').textContent()).toContain('# 实际文件')
      expect(page.url()).toBe(originalUrl)
      expect(ctx.spaceRegistry.snapshot(space.id).pages.map(item => item.id)).toEqual(pageIds)
      await editor.locator(':scope > p').last().click()
      await page.keyboard.press('End')
      await page.keyboard.press('Enter')
      await page.keyboard.type('@Workspace')
      await page.getByRole('option', { name: 'Workspace project', exact: true }).click()
      await page.getByRole('menuitem', { name: '资料', exact: true }).click()
      await page.getByRole('menuitem', { name: '深入', exact: true }).click()
      await page.getByRole('menuitem', { name: '最内层', exact: true }).waitFor()
      await rm(join(projectDirectory, '资料', '深入', '最内层'), { recursive: true })
      await page.getByRole('menuitem', { name: '最内层', exact: true }).click()
      await page.getByRole('alert').waitFor()
      expect(await editor.textContent()).toContain('@Workspace')
      const ime = await page.context().newCDPSession(page)
      try {
        await search.focus()
        await ime.send('Input.imeSetComposition', { text: '恢复', selectionStart: 2, selectionEnd: 2 })
        await ime.send('Input.insertText', { text: '恢复' })
      } finally { await ime.detach() }
      expect(await search.inputValue()).toBe('恢复')
      expect(await editor.textContent()).toContain('@Workspace')
      await mkdir(join(projectDirectory, '资料', '深入', '最内层'))
      await writeFile(join(projectDirectory, '资料', '深入', '最内层', '恢复.md'), '# Restored directory')
      await page.getByRole('button', { name: 'Retry', exact: true }).click()
      await page.getByRole('menuitem', { name: '资料/深入/最内层/恢复.md', exact: true }).waitFor()
      expect(await search.inputValue()).toBe('恢复')
      expect(await page.getByRole('alert').count()).toBe(0)
      await page.getByRole('menuitem', { name: 'Insert this folder', exact: true }).click()
      const folderLink = editor.locator('[data-linked-content] button[title="最内层"]')
      const folderReference = { spaceId: space.id, mountId: projectMountId, path: '资料/深入/最内层', kind: 'directory' as const }
      const folderHref = contentReferenceLink({ type: 'project', ...folderReference })
      await folderLink.waitFor()
      await expect.poll(() => ctx.spaceRegistry.listRevisions(documentPage.id).at(-1)?.blocks.filter(block => block.type === 'linkedContent').at(-1)).toMatchObject({ url: folderHref })
      await expect.poll(() => page.locator('[data-draft]').textContent()).toBe('')
      await expect.poll(() => ctx.spaceRegistry.listRevisions(documentPage.id).at(-1)?.blocks.filter(block => block.type === 'linkedContent').at(-1)).toMatchObject({ url: folderHref })
      await folderLink.click()
      await expect.poll(() => page.locator('[data-open-project]').textContent()).toBe(JSON.stringify(folderReference))
      await expect.poll(async () => {
        const state = JSON.parse(await page.locator('[data-project-state]').textContent() ?? '{}') as { relativePath?: string }
        return state.relativePath
      })
        .toBe(folderReference.path)
      await expect.poll(() => page.locator('[data-project-state]').textContent()).toContain('恢复.md')
      expect(ctx.spaceRegistry.snapshot(space.id).pages.map(item => item.id)).toEqual(pageIds)
      await editor.locator(':scope > p').last().click()
      await page.keyboard.press('End')
      await page.keyboard.press('Enter')
      await page.keyboard.type('@Workspace')
      await page.getByRole('option', { name: 'Workspace project', exact: true }).waitFor()
      await page.keyboard.press('Enter')
      await search.waitFor()
      await search.press('Escape')
      expect(await search.count()).toBe(0)
      expect(await editor.evaluate(element => element === document.activeElement)).toBe(true)
      expect(await editor.textContent()).toContain('@Workspace')
      return
    }
    if (input === 'table') {
      const blocks = [
        { id: 'table-header', type: 'paragraph' as const, text: '| Quantity | $|AB|$ |' },
        { id: 'table-divider', type: 'paragraph' as const, text: '| --- | --- |' },
        { id: 'table-body', type: 'paragraph' as const, text: '| Length | $|x|+|y|$ |' },
      ]
      const imported = await controller.editBlocks({ pageId: documentPage.id, expectedHeadId: documentPage.headRevisionId,
        authorId: 'owner', blocks })
      await page.evaluate(refreshDocument)
      await page.getByRole('table').waitFor()
      expect(await page.getByRole('cell').count()).toBe(4)
      expect(await page.locator('table .katex').count()).toBe(2)
      await page.evaluate(refreshDocument)
      expect(ctx.spaceRegistry.getPage(documentPage.id)?.headRevisionId).toBe(imported.revisionId)
      expect(ctx.spaceRegistry.listRevisions(documentPage.id).at(-1)?.blocks).toEqual(blocks)
      const cell = page.getByRole('cell').nth(2).getByRole('textbox')
      await cell.fill('Updated length')
      await expect.poll(() => page.locator('[data-draft]').textContent()).toBe('')
      await expect.poll(() => ctx.spaceRegistry.listRevisions(documentPage.id).at(-1)?.blocks[0])
        .toEqual({ id: 'table-header', type: 'table', rows: [['Quantity', '$|AB|$'], ['Updated length', '$|x|+|y|$']] })
      expect(await cell.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true)
      const saved = await controller.readBody({ pageId: documentPage.id })
      expect(saved.kind).toBe('text')
      if (saved.kind === 'text') expect(saved.text).toContain('$|AB|$')
      await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
      await page.addStyleTag({ content: fixture.css })
      await page.addScriptTag({ content: fixture.script })
      await page.getByRole('table').waitFor()
      expect(await page.getByRole('cell').count()).toBe(4)
      expect(await page.locator('table .katex').count()).toBe(2)
      expect(await page.getByRole('cell').nth(2).textContent()).toBe('Updated length')
      return
    }
    await editor.focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
    await page.keyboard.press('Backspace')
    const first = input === 'keyboard' ? 'First paragraph.' : '第一段：直接编辑并保留光标。'
    if (input === 'keyboard') await page.keyboard.type(first)
    else {
      const ime = await page.context().newCDPSession(page)
      try {
        await ime.send('Input.imeSetComposition', { text: first, selectionStart: first.length, selectionEnd: first.length })
        await ime.send('Input.insertText', { text: first })
      } finally { await ime.detach() }
    }
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('第二段')
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('公式 ')
    await page.keyboard.type('$12 \\alpha$', { delay: 70 })
    await page.locator('.katex').waitFor({ timeout: 3000 })
    await page.evaluate(refreshDocument)
    await expect.poll(() => page.locator('[data-draft]').textContent()).toBe('')
    await expect
      .poll(async () => {
        const blocks = JSON.parse((await page.locator('[data-document]').textContent()) ?? '[]') as {
          text: string
        }[]
        return blocks.at(-1)?.text
      })
      .toBe('公式 $12 \\alpha$')
    expect(
      await editor.evaluate((root) => {
        const selection = root.ownerDocument.getSelection()
        const anchor = selection?.anchorNode
        const element = anchor?.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor?.parentElement
        return element?.closest('p')?.textContent ?? null
      }),
    ).toContain('公式 ')
    await page.keyboard.insertText(' 后续文字')
    await expect
      .poll(() => editor.locator(':scope > p').allTextContents())
      .toEqual([first, '第二段', expect.stringContaining('后续文字')])
    await expect
      .poll(async () => {
        const blocks = JSON.parse((await page.locator('[data-document]').textContent()) ?? '[]') as {
          text: string
        }[]
        return blocks.map(block => block.text)
      })
      .toEqual([first, '第二段', '公式 $12 \\alpha$ 后续文字'])
    expect(await page.locator('[data-error]').textContent()).toBe('')
  })
})
