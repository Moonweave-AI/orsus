import { inflateSync } from 'node:zlib'
import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { kroki } from '../src/apps/kroki.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><text>Hello</text></svg>'

describe('Kroki', () => {
  it('passes definition metadata and JSON Schema checks', () => {
    expect(kroki.id).toBe('kroki')
    expect(kroki.examples.length).toBeGreaterThanOrEqual(2)
    for (const op of kroki.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
  })

  it('checks /health and rejects 401', async () => {
    const okServer = await appServer(({ path }) => path === '/health'
      ? { json: { status: 'pass', version: { kroki: { number: '0.27.0' }, mermaid: '11.4.0' } } }
      : undefined)
    await expect(kroki.check(appContext(kroki, { baseUrl: okServer.url })))
      .resolves.toEqual({ account: 'Kroki 0.27.0', version: '0.27.0' })

    const refusedServer = await appServer(() => ({ status: 401, body: 'Unauthorized' }))
    await expect(kroki.check(appContext(kroki, { baseUrl: refusedServer.url })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('runs every render and health operation and verifies encoded GET URL round-trip', async () => {
    const server = await appServer(({ method, path }) => {
      if (method === 'GET' && path === '/health') {
        return { json: { status: 'pass', version: { kroki: { number: '0.27.0' }, mermaid: '11.4.0', graphviz: '12.2.0' } } }
      }
      if (method === 'POST' && (path === '/graphviz/svg' || path === '/mermaid/svg')) {
        return { headers: { 'content-type': 'image/svg+xml' }, body: SVG }
      }
      if (method === 'POST' && path === '/plantuml/txt') {
        return { headers: { 'content-type': 'text/plain' }, body: '+---+\n| A |\n+---+' }
      }
      if (method === 'POST' && path === '/mermaid/png') {
        return { headers: { 'content-type': 'image/png' }, body: Buffer.from([0x89, 0x50, 0x4e, 0x47]) }
      }
      if (method === 'GET' && path.startsWith('/graphviz/svg/')) {
        return { headers: { 'content-type': 'image/svg+xml' }, body: SVG }
      }
      return undefined
    })
    const context = appContext(kroki, { baseUrl: server.url })

    await expect(run(kroki, 'server.health', {}, context)).resolves.toMatchObject({
      data: { status: 'pass', version: '0.27.0', engines: { mermaid: '11.4.0', graphviz: '12.2.0' } },
    })
    await expect(run(kroki, 'diagrams.render-svg', {
      diagramType: 'graphviz',
      source: 'digraph G { A -> B }',
      options: { layout: 'dot' },
    }, context)).resolves.toMatchObject({
      data: { diagramType: 'graphviz', format: 'svg', svg: SVG },
    })
    await expect(run(kroki, 'diagrams.render-mermaid', { source: 'graph TD; A-->B;' }, context)).resolves.toMatchObject({
      data: { diagramType: 'mermaid', format: 'svg', svg: SVG },
    })
    await expect(run(kroki, 'diagrams.render-text', { diagramType: 'plantuml', format: 'txt', source: '@startuml\nA -> B\n@enduml' }, context))
      .resolves.toMatchObject({ data: { diagramType: 'plantuml', format: 'txt', text: '+---+\n| A |\n+---+' } })
    await expect(run(kroki, 'diagrams.render-binary', { diagramType: 'mermaid', format: 'png', source: 'graph TD; A-->B;' }, context))
      .resolves.toMatchObject({ data: { diagramType: 'mermaid', format: 'png', mimeType: 'image/png', bytes: 4, base64: 'iVBORw==' } })

    const urlResult = await run(kroki, 'diagrams.render-url', { diagramType: 'graphviz', source: 'digraph G { A -> B }' }, context)
    expect(urlResult.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/graphviz\/svg\/[A-Za-z0-9_-]+=*$/u)
    const encoded = urlResult.url?.split('/').at(-1) ?? ''
    const decoded = inflateSync(Buffer.from(encoded.replace(/-/gu, '+').replace(/_/gu, '/'), 'base64')).toString('utf8')
    expect(decoded).toBe('digraph G { A -> B }')

    const graphvizPost = server.received.find(request => request.method === 'POST' && request.path === '/graphviz/svg')
    expect(JSON.parse(graphvizPost?.body.toString() ?? '{}')).toEqual({
      diagram_source: 'digraph G { A -> B }',
      diagram_options: { layout: 'dot' },
    })
  })

  it('handles 404 and reports INTEGRATION_BAD_ANSWER for non-SVG or invalid health JSON', async () => {
    const missingServer = await appServer(() => undefined)
    await expect(run(kroki, 'diagrams.render-svg', { diagramType: 'unknown-engine', source: 'A -> B' }, appContext(kroki, { baseUrl: missingServer.url })))
      .rejects.toMatchObject({ problem: 'not-found', status: 404 })

    const badServer = await appServer(({ path }) => path === '/health'
      ? { json: { unexpected: true } }
      : { body: '<html>error</html>' })
    const context = appContext(kroki, { baseUrl: badServer.url })
    await expect(run(kroki, 'diagrams.render-svg', { diagramType: 'mermaid', source: 'graph TD; A-->B;' }, context))
      .rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
    await expect(kroki.check(context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('matches presentation views and image/document/table result fields against real Kroki answers', async () => {
    const server = await appServer(({ method, path }) => {
      if (method === 'GET' && path === '/health') {
        return { json: { status: 'pass', version: { kroki: { number: '0.27.0' }, mermaid: '11.4.0' } } }
      }
      if (method === 'POST' && (path === '/graphviz/svg' || path === '/mermaid/svg')) {
        return { headers: { 'content-type': 'image/svg+xml' }, body: SVG }
      }
      if (method === 'POST' && path === '/plantuml/txt') {
        return { headers: { 'content-type': 'text/plain' }, body: '+---+\n| A |\n+---+' }
      }
      if (method === 'POST' && path === '/mermaid/png') {
        return { headers: { 'content-type': 'image/png' }, body: Buffer.from([0x89, 0x50, 0x4e, 0x47]) }
      }
      if (method === 'GET' && path.startsWith('/graphviz/svg/')) {
        return { headers: { 'content-type': 'image/svg+xml' }, body: SVG }
      }
      return undefined
    })
    const context = appContext(kroki, { baseUrl: server.url })
    const presentation = kroki.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#ff3670')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'image': return [view.svg, ...(view.title === undefined ? [] : [view.title])]
        case 'document': return [view.text, ...(view.title === undefined ? [] : [view.title])]
        case 'table': return (view.columns ?? []).map(col => col.field)
        default: return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(kroki, view.operation, view.input, context)
      expect(out.data).toBeDefined()
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'server.health': {},
      'diagrams.render-svg': { diagramType: 'graphviz', source: 'digraph G { A -> B }' },
      'diagrams.render-mermaid': { source: 'graph TD; A-->B;' },
      'diagrams.render-url': { diagramType: 'graphviz', source: 'digraph G { A -> B }' },
      'diagrams.render-text': { diagramType: 'plantuml', format: 'txt', source: '@startuml\nA -> B\n@enduml' },
      'diagrams.render-binary': { diagramType: 'mermaid', format: 'png', source: 'graph TD; A-->B;' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(kroki, opId, sampleInputs[opId], context)
      const row = out.data as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }
  })
})
