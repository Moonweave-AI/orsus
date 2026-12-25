/**
 * Kroki HTTP API app definition: render text diagrams to SVG, text, or binary images and inspect server health.
 * @module
 */

import { deflateSync } from 'node:zlib'
import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, noAuth, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppResponse, OperationDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const Health = z.object({
  status: z.string(),
  version: z.object({
    kroki: z.object({
      number: z.string(),
      build_hash: z.string().nullish(),
    }).nullish(),
  }).catchall(z.unknown()).nullish(),
})

const diagramType = z.string().regex(/^[a-z0-9-]+$/u).max(40)
  .describe('Kroki diagram engine name such as mermaid, plantuml, graphviz, d2, erd, c4plantuml, blockdiag, or excalidraw')
const diagramSource = z.string().min(1).describe('Plain-text diagram source code')
const diagramOptions = z.record(z.string().min(1), z.string()).optional()
  .describe('Optional engine-specific rendering options passed in diagram_options')

const BINARY_MIME: Readonly<Record<'png' | 'pdf' | 'jpeg', string>> = {
  png: 'image/png',
  pdf: 'application/pdf',
  jpeg: 'image/jpeg',
}

function assertSvg(svg: string, status: number): void {
  if (!svg.includes('<svg')) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', {
      problem: 'bad-answer', status,
    })
  }
}

function encodeDiagram(source: string): string {
  return deflateSync(Buffer.from(source, 'utf8'), { level: 9 }).toString('base64url')
}

function diagramJson(source: string, options: Readonly<Record<string, string>> | undefined) {
  return {
    diagram_source: source,
    ...options === undefined ? {} : { diagram_options: options },
  }
}

function svgDiagramResult(engine: string, response: AppResponse) {
  const svg = response.text()
  assertSvg(svg, response.status)
  return {
    data: {
      diagramType: engine,
      format: 'svg' as const,
      bytes: response.bytes.byteLength,
      svg: clip(svg, 60_000),
    },
  }
}

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'server.health',
    title: { en: 'Check Kroki health', zh: '检查 Kroki 状态' },
    description: 'Read the Kroki server health status, Kroki version, and available diagram engine versions.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http }) {
      const health = await http.json(Health, { path: 'health' })
      const engines: Record<string, string> = {}
      if (health.version != null) {
        for (const [name, value] of Object.entries(health.version)) {
          if (name === 'kroki') continue
          if (typeof value === 'string') engines[name] = value
        }
      }
      return {
        data: {
          status: health.status,
          ...health.version?.kroki?.number == null ? {} : { version: health.version.kroki.number },
          engines,
        },
      }
    },
  }),
  operation({
    id: 'diagrams.render-svg',
    title: { en: 'Render a diagram to SVG', zh: '将图表渲染为 SVG' },
    description: 'Render plain-text diagram source (Mermaid, PlantUML, GraphViz, D2, and other Kroki engines) to SVG markup.',
    effect: 'read',
    input: z.strictObject({
      diagramType,
      source: diagramSource,
      options: diagramOptions,
    }),
    async run({ http }, input) {
      const response = await http.send({
        method: 'POST',
        path: '{diagramType}/svg',
        params: { diagramType: input.diagramType },
        headers: { accept: 'image/svg+xml' },
        json: diagramJson(input.source, input.options),
      })
      return svgDiagramResult(input.diagramType, response)
    },
  }),
  operation({
    id: 'diagrams.render-mermaid',
    title: { en: 'Render a Mermaid diagram', zh: '渲染 Mermaid 图表' },
    description: 'Render Mermaid flowchart, sequence, state, or class diagram text into SVG markup via Kroki.',
    effect: 'read',
    input: z.strictObject({
      source: diagramSource,
      options: diagramOptions,
    }),
    async run({ http }, input) {
      const response = await http.send({
        method: 'POST',
        path: 'mermaid/svg',
        headers: { accept: 'image/svg+xml' },
        json: diagramJson(input.source, input.options),
      })
      return svgDiagramResult('mermaid', response)
    },
  }),
  operation({
    id: 'diagrams.render-text',
    title: { en: 'Render a text diagram', zh: '渲染文本格式图表' },
    description: 'Render a diagram to plain ASCII or Unicode text using an engine that supports text output such as PlantUML.',
    effect: 'read',
    input: z.strictObject({
      diagramType,
      format: z.enum(['txt', 'utxt']).default('txt').describe('Text output format: txt for ASCII or utxt for Unicode'),
      source: diagramSource,
      options: diagramOptions,
    }),
    async run({ http }, input) {
      const response = await http.send({
        method: 'POST',
        path: '{diagramType}/{format}',
        params: { diagramType: input.diagramType, format: input.format },
        headers: { accept: 'text/plain' },
        json: {
          diagram_source: input.source,
          ...input.options === undefined ? {} : { diagram_options: input.options },
        },
      })
      const text = response.text()
      if (text.trim() === '') {
        throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', {
          problem: 'bad-answer', status: response.status,
        })
      }
      return {
        data: {
          diagramType: input.diagramType,
          format: input.format,
          text: clip(text, 60_000),
        },
      }
    },
  }),
  operation({
    id: 'diagrams.render-binary',
    title: { en: 'Render a diagram to PNG or PDF', zh: '将图表渲染为 PNG 或 PDF' },
    description: 'Render plain-text diagram source to a base64-encoded PNG, JPEG, or PDF output via Kroki.',
    effect: 'read',
    input: z.strictObject({
      diagramType,
      format: z.enum(['png', 'pdf', 'jpeg']).default('png').describe('Binary output format'),
      source: diagramSource,
      options: diagramOptions,
    }),
    async run({ http }, input) {
      const mimeType = BINARY_MIME[input.format]
      const response = await http.send({
        method: 'POST',
        path: '{diagramType}/{format}',
        params: { diagramType: input.diagramType, format: input.format },
        headers: { accept: mimeType },
        json: {
          diagram_source: input.source,
          ...input.options === undefined ? {} : { diagram_options: input.options },
        },
      })
      if (response.bytes.byteLength === 0) {
        throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', {
          problem: 'bad-answer', status: response.status,
        })
      }
      return {
        data: {
          diagramType: input.diagramType,
          format: input.format,
          mimeType,
          bytes: response.bytes.byteLength,
          base64: clip(Buffer.from(response.bytes).toString('base64'), 60_000),
        },
      }
    },
  }),
  operation({
    id: 'diagrams.render-url',
    title: { en: 'Render via shareable GET URL', zh: '通过可分享链接渲染图表' },
    description: 'Compress and base64url-encode diagram source, fetch SVG via Kroki GET, and return the shareable diagram URL with the SVG markup.',
    effect: 'read',
    input: z.strictObject({
      diagramType,
      source: diagramSource,
    }),
    async run({ connection, http }, input) {
      const encoded = encodeDiagram(input.source)
      const response = await http.send({
        method: 'GET',
        path: '{diagramType}/svg/{encoded}',
        params: { diagramType: input.diagramType, encoded },
        headers: { accept: 'image/svg+xml' },
      })
      const svg = response.text()
      assertSvg(svg, response.status)
      const url = `${connection.baseUrl}/${encodeURIComponent(input.diagramType)}/svg/${encodeURIComponent(encoded)}`
      return {
        url,
        data: {
          diagramType: input.diagramType,
          format: 'svg',
          url,
          bytes: response.bytes.byteLength,
          svg: clip(svg, 60_000),
        },
      }
    },
  }),
]

const presentation: AppPresentation = {
  accent: '#ff3670',
  views: [
    {
      id: 'engines',
      title: { en: 'Engines', zh: '渲染引擎' },
      operation: 'server.health',
      input: {},
      empty: { en: 'No engine status reported', zh: '未报告渲染引擎状态' },
    },
  ],
  results: {
    'server.health': {
      kind: 'table',
      columns: [
        { field: 'status', label: { en: 'Status', zh: '状态' } },
        { field: 'engines', label: { en: 'Engines', zh: '引擎版本' } },
      ],
    },
    'diagrams.render-svg': { kind: 'image', svg: 'svg', title: 'diagramType' },
    'diagrams.render-mermaid': { kind: 'image', svg: 'svg', title: 'diagramType' },
    'diagrams.render-url': { kind: 'image', svg: 'svg', title: 'diagramType' },
    'diagrams.render-text': { kind: 'document', title: 'diagramType', text: 'text', format: 'code' },
    'diagrams.render-binary': {
      kind: 'table',
      columns: [
        { field: 'diagramType', label: { en: 'Engine', zh: '引擎' } },
        { field: 'format', label: { en: 'Format', zh: '格式' } },
        { field: 'mimeType', label: { en: 'MIME type', zh: '媒体类型' } },
        { field: 'bytes', label: { en: 'Bytes', zh: '字节数' } },
      ],
    },
  },
}

/** The Kroki app. */
export const kroki = defineApp({
  id: 'kroki',
  name: 'Kroki',
  summary: { en: 'Turn plain-text diagrams (Mermaid, PlantUML, GraphViz, D2) into SVG and images', zh: '将 Mermaid、PlantUML、GraphViz、D2 等纯文本图表渲染为 SVG 与图片' },
  family: 'design',
  cost: 'free',
  server: { kind: 'self-hosted', placeholder: 'http://localhost:8000', defaultUrl: 'http://localhost:8000' },
  auth: [noAuth()],
  operations,
  presentation,
  examples: [
    { en: 'Render this Mermaid sequence diagram of our sign-in flow to SVG', zh: '把这个登录流程的 Mermaid 时序图渲染为 SVG' },
    { en: 'Draw a GraphViz service dependency diagram with a shareable Kroki link', zh: '用 GraphViz 绘制服务依赖图并生成可分享的 Kroki 链接' },
    { en: 'Check which diagram engines and versions this Kroki server supports', zh: '查看这台 Kroki 服务器支持的图表引擎与版本' },
  ],
  tested: 'HTTP API (documentation of December 2026)',
  async check({ http }) {
    const health = await http.json(Health, { path: 'health' })
    if (health.status !== 'pass' && health.status !== 'ok') {
      throw new IntegrationError('The Kroki server reported itself unhealthy', 'INTEGRATION_FAILED', { problem: 'server-error' })
    }
    const version = health.version?.kroki?.number
    return {
      account: version === undefined ? 'Kroki' : `Kroki ${version}`,
      ...version === undefined ? {} : { version },
    }
  },
})
