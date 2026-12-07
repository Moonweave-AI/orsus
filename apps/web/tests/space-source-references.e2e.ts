/** Chromium source mentions use real syntax tokens, keyboard events, and SQLite reference lookup. */
import { join } from 'node:path'
import { build } from 'vite'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { contentReferences, type SpaceContentReference } from '@moonweaveai/cantilune-space/references'
import { api } from '../../../packages/client/ui-space/tests/space-api.ts'
import { SpaceScreenStore } from '../../../packages/client/ui-space/src/client/store.ts'
import { REPO_ROOT, newEnglishPage } from './support.ts'

async function compileSource(): Promise<{ script: string; css: string }> {
  const source = (file: string): string => JSON.stringify(join(REPO_ROOT, 'packages/client', file).replaceAll('\\', '/'))
  const entry = join(REPO_ROOT, 'apps/web/space-source-reference-fixture.tsx')
  const code = `
    import React, { useSyncExternalStore } from 'react'
    import { createRoot } from 'react-dom/client'
    import { SpaceSourceEditor } from ${source('ui-space/src/client/SpaceSourceEditor.tsx')}
    import { SpaceScreenStore } from ${source('ui-space/src/client/store.ts')}
    import { en } from ${source('ui-space/src/client/locales.ts')}
    import ${source('web/src/base.css')}
    import ${source('ui-theme/src/styles/base.css')}
    import ${source('ui-theme/src/styles/design-platform.css')}
    const store = new SpaceScreenStore({
      listSpaces: window.sourceListSpaces, snapshot: window.sourceSnapshot, project: window.sourceProject,
      bindings: window.sourceBindings, readBody: window.sourceReadBody, watchMount: window.sourceWatchMount,
      setDirty: window.sourceSetDirty, saveText: window.sourceSaveText, visitPage: window.sourceVisitPage, cite: window.sourceCite, setCursor: window.sourceSetCursor,
    })
    function Source() {
      const state = useSyncExternalStore(callback => store.subscribe(callback), () => store.getSnapshot())
      const page = state.snapshot?.pages.find(item => item.id === state.pageId)
      if (page === undefined || state.body?.kind !== 'text') return null
      return <main style={{padding:24}}><SpaceSourceEditor pageId={page.id} revisionId={page.headRevisionId}
        title={page.title} text={state.body.text} locked={false} draft={state.documentDrafts[page.id]}
        loadContentReferences={window.sourceReferences} t={key => en[key]}
        onChange={(text, base) => { void store.saveDocument(page.id, text, [], base) }}
        onRetry={() => { void store.retryDocument(page.id) }} onDiscard={() => store.discardDocumentDraft(page.id)} />
        {state.error === null ? null : <p role="alert">{state.error}</p>}
      </main>
    }
    void store.selectSpace(window.sourceSpaceId).then(() => store.selectPage(window.sourcePageId))
    createRoot(document.getElementById('root')).render(<Source />)
  `
  const result = await build({ configFile: false, root: join(REPO_ROOT, 'apps/web'), logLevel: 'error',
    plugins: [{ name: 'source-reference-fixture', resolveId: id => id === entry ? entry : undefined,
      load: id => id === entry ? code : undefined }],
    esbuild: { jsx: 'automatic', jsxDev: false }, define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: { write: false, minify: false, lib: { entry, name: 'SourceReferenceFixture', formats: ['iife'] } },
  })
  if ('on' in result) throw new Error('Unexpected watched source build')
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(value => value.output)
  return {
    script: outputs.flatMap(item => item.type === 'chunk' ? [item.code] : []).join('\n'),
    css: outputs.flatMap(item => item.type === 'asset' && item.fileName.endsWith('.css') ? [typeof item.source === 'string' ? item.source : new TextDecoder().decode(item.source)] : []).join('\n'),
  }
}

it('inserts exact page-block references into highlighted TypeScript and Python source without losing the caret', async () => {
  const compiled = await compileSource()
  const browser = await chromium.launch({ headless: true }); onTestFinished(() => browser.close())
  const host = await api(); onTestFinished(host.dispose)
  const store = new SpaceScreenStore(host.api), controller = host.ctx.spaceController
  await store.createSpace('Source reference editing')
  const spaceId = store.getSnapshot().spaceId!
  await store.createPage('content', 'Reference page')
  const targetId = store.getSnapshot().pageId!
  await store.saveDocument(targetId, 'Exact instructions', [{ id: 'instructions', type: 'paragraph', text: 'Exact instructions' }])
  for (const [name, original] of [['source.ts', 'const value = 1;\n// reference '], ['source.py', 'value = 1\n# reference ']] as const) {
    const created = await controller.createPage({ spaceId, actorId: 'owner', title: name, kind: 'content',
      bodyKind: 'file', mediaType: 'text/plain', text: original })
    const page = await newEnglishPage(browser)
    const errors: string[] = []
    page.on('pageerror', (error) => { errors.push(error.message) })
    await page.exposeFunction('sourceListSpaces', host.api.listSpaces.bind(host.api))
    await page.exposeFunction('sourceSnapshot', host.api.snapshot.bind(host.api))
    await page.exposeFunction('sourceProject', host.api.project.bind(host.api))
    await page.exposeFunction('sourceBindings', host.api.bindings.bind(host.api))
    await page.exposeFunction('sourceReadBody', host.api.readBody.bind(host.api))
    await page.exposeFunction('sourceWatchMount', host.api.watchMount.bind(host.api))
    await page.exposeFunction('sourceSetDirty', host.api.setDirty.bind(host.api))
    await page.exposeFunction('sourceSaveText', host.api.saveText.bind(host.api))
    await page.exposeFunction('sourceVisitPage', host.api.visitPage.bind(host.api))
    await page.exposeFunction('sourceCite', host.api.cite.bind(host.api))
    await page.exposeFunction('sourceSetCursor', host.api.setCursor.bind(host.api))
    await page.exposeFunction('sourceReferences', (query: string, parent?: SpaceContentReference, beforeSeq?: number) => controller.referenceCandidates({
      actorId: 'owner', query, ...(parent === undefined ? {} : { parent }), ...(beforeSeq === undefined ? {} : { beforeSeq }),
    }))
    await page.setContent('<div id="root"></div>')
    await page.evaluate(({ currentSpace, currentPage }) => {
      Object.assign(window, { sourceSpaceId: currentSpace, sourcePageId: currentPage })
    }, { currentSpace: spaceId, currentPage: created.page.id })
    await page.addStyleTag({ content: compiled.css })
    await page.addScriptTag({ content: compiled.script })
    const editor = page.getByRole('textbox', { name })
    await expect.poll(() => editor.locator('[data-highlight-language]').getAttribute('data-highlight-language')).toBe(name.endsWith('.ts') ? 'typescript' : 'python')
    await editor.click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type('@Reference')
    await page.getByRole('option', { name: 'Reference page' }).waitFor()
    if (name.endsWith('.ts')) await page.keyboard.press('Enter')
    else await page.getByRole('option', { name: 'Reference page' }).click()
    await page.getByRole('menuitem', { name: /Exact instructions/ }).click()
    await page.keyboard.type(' after')
    await expect.poll(async () => (await controller.readBody({ pageId: created.page.id })).kind).toBe('text')
    await expect.poll(async () => {
      const body = await controller.readBody({ pageId: created.page.id })
      return body.kind === 'text' ? body.text : ''
    }).toContain(') after')
    const body = await controller.readBody({ pageId: created.page.id })
    if (body.kind !== 'text') throw new Error('Source file body is not text')
    expect(body.text.startsWith(original)).toBe(true)
    expect(body.text).toContain('[Exact instructions](#cantilune-content=')
    expect(contentReferences(body.text)).toEqual([expect.objectContaining({ type: 'page', pageId: targetId,
      anchor: { unit: 'block', blockId: 'instructions' } })])
    expect(body.text).not.toContain('@Reference')
    expect(await editor.innerText()).toBe(body.text)
    await page.keyboard.type(' @Reference')
    await page.getByRole('option', { name: 'Reference page' }).click()
    await page.getByRole('textbox', { name: 'Search pages, projects, or conversations' }).waitFor()
    await page.keyboard.press('Escape')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.type(' continued')
    await expect.poll(async () => {
      const body = await controller.readBody({ pageId: created.page.id })
      return body.kind === 'text' ? body.text : ''
    }).toBe(`${body.text} @Reference continued`)
    expect(errors).toEqual([])
    await page.close()
  }
})
