import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  BUNDLED_TEMPLATE_DIRECTORY, MAX_TEMPLATE_BYTES, groupByModel, instantiate, loadTemplates, parseTemplate, type ComfyTemplate,
} from '../src/template.ts'

type Document = Record<string, unknown>

function textToImage(): Document {
  return {
    version: 1, model: 'm', kind: 'text-to-image', sizes: ['64x64'], output: '2',
    workflow: {
      1: { class_type: 'EmptyLatentImage', inputs: { width: { $param: 'width' }, height: { $param: 'height' }, batch_size: { $param: 'count' } } },
      2: { class_type: 'SaveImage', inputs: { text: { $param: 'prompt' }, images: ['1', 0], label: 'x', flag: true, nothing: null, list: [1, 2] } },
    },
  }
}

function workflowOf(document: Document): Record<string, { inputs: Record<string, unknown> }> {
  return document.workflow as Record<string, { inputs: Record<string, unknown> }>
}

describe('parseTemplate', () => {
  it('accepts a valid template and keeps node metadata', () => {
    const document = textToImage()
    Object.assign(workflowOf(document)['1'] as object, { _meta: { title: 'Latent' } })
    const template = parseTemplate(document, 't.json')
    expect(template).toMatchObject({ file: 't.json', model: 'm', kind: 'text-to-image', sizes: ['64x64'], output: '2' })
    expect(template.nodes['1']?._meta).toEqual({ title: 'Latent' })
    expect(template.nodes['2']?._meta).toBeUndefined()
  })

  it.each([
    ['unknown top-level field', (d: Document) => { d.extra = 1 }, 'extra'],
    ['wrong version', (d: Document) => { d.version = 2 }, 'version'],
    ['bad model id', (d: Document) => { d.model = '../x' }, 'model'],
    ['unknown kind', (d: Document) => { d.kind = 'video' }, 'kind'],
    ['empty sizes for text-to-image', (d: Document) => { d.sizes = [] }, 'at least one'],
    ['malformed size', (d: Document) => { d.sizes = ['big'] }, 'sizes'],
    ['output node missing', (d: Document) => { d.output = '9' }, 'names node "9"'],
    ['node with extra field', (d: Document) => { Object.assign(workflowOf(d)['1'] as object, { extra: 1 }) }, 'workflow'],
    ['link to a missing node', (d: Document) => { workflowOf(d)['2']!.inputs.images = ['7', 0] }, 'links to node "7"'],
    ['unknown parameter', (d: Document) => { workflowOf(d)['2']!.inputs.text = { $param: 'steps' } }, 'unknown parameter "steps"'],
    ['object that is not a parameter', (d: Document) => { workflowOf(d)['2']!.inputs.text = { other: 1 } }, 'only {"$param": name}'],
    ['parameter with a second key', (d: Document) => { workflowOf(d)['2']!.inputs.text = { $param: 'prompt', extra: 1 } }, 'only {"$param": name}'],
    ['parameter inside a list', (d: Document) => { workflowOf(d)['2']!.inputs.list = [{ $param: 'prompt' }] }, 'inside a list'],
    ['parameter the kind does not take', (d: Document) => { workflowOf(d)['2']!.inputs.text = { $param: 'mask' } }, 'does not take'],
    ['missing required parameter', (d: Document) => { workflowOf(d)['1']!.inputs.batch_size = 1 }, 'must use parameter "count"'],
  ])('rejects %s', (_label, change, message) => {
    const document = textToImage()
    change(document)
    expect(() => parseTemplate(document, 'bad.json')).toThrow(message)
    expect(() => parseTemplate(document, 'bad.json')).toThrow('template bad.json')
  })

  it('rejects sizes on an edit kind and names the document when the issue has no path', () => {
    const edit: Document = {
      version: 1, model: 'm', kind: 'image-to-image', sizes: ['64x64'], output: '1',
      workflow: { 1: { class_type: 'N', inputs: { text: { $param: 'prompt' }, image: { $param: 'image' } } } },
    }
    expect(() => parseTemplate(edit, 'e.json')).toThrow('applies to text-to-image only')
    expect(() => parseTemplate(7, 'e.json')).toThrow('`document`')
  })

  it('rejects a value that is not JSON', () => {
    const document = textToImage()
    workflowOf(document)['2']!.inputs.bad = undefined
    expect(() => parseTemplate(document, 'bad.json')).toThrow('not a JSON value')
  })
})

describe('instantiate', () => {
  it('fills parameters and leaves literals, links, and metadata alone', () => {
    const document = textToImage()
    Object.assign(workflowOf(document)['1'] as object, { _meta: { title: 'Latent' } })
    const workflow = instantiate(parseTemplate(document, 't.json'), { prompt: 'a fox', width: 64, height: 32, count: 2 })
    expect(workflow['1']).toEqual({ class_type: 'EmptyLatentImage', inputs: { width: 64, height: 32, batch_size: 2 }, _meta: { title: 'Latent' } })
    expect(workflow['2']?.inputs).toEqual({ text: 'a fox', images: ['1', 0], label: 'x', flag: true, nothing: null, list: [1, 2] })
    expect(workflow['2']).not.toHaveProperty('_meta')
  })

  it('fails when a used parameter has no value', () => {
    const template = parseTemplate(textToImage(), 't.json')
    expect(() => instantiate(template, { prompt: 'x', width: 1, height: 1 })).toThrow('needs a value for "count"')
  })
})

describe('bundled templates', () => {
  let templates: readonly ComfyTemplate[]
  beforeEach(async () => { templates = await loadTemplates(BUNDLED_TEMPLATE_DIRECTORY) })

  it('ships text-to-image, image-to-image, and inpainting for one model', () => {
    expect(templates.map(template => [template.file, template.kind, template.model])).toEqual([
      ['image-to-image.json', 'image-to-image', 'sd15'],
      ['inpainting.json', 'inpainting', 'sd15'],
      ['text-to-image.json', 'text-to-image', 'sd15'],
    ])
    expect([...groupByModel(templates).keys()]).toEqual(['sd15'])
    expect(groupByModel(templates).get('sd15')?.['text-to-image']?.sizes).toContain('512x512')
  })

  it.each([
    ['text-to-image', { prompt: 'a fox', width: 512, height: 512, count: 1, seed: 7 }],
    ['image-to-image', { prompt: 'a fox', image: 'in.png', seed: 7 }],
    ['inpainting', { prompt: 'a fox', image: 'in.png', mask: 'mask.png', seed: 7 }],
  ] as const)('instantiates %s into a connected graph', (kind, values) => {
    const template = templates.find(candidate => candidate.kind === kind) as ComfyTemplate
    const workflow = instantiate(template, values)
    const output = workflow[template.output]
    expect(output?.class_type).toBe('SaveImage')
    expect(JSON.stringify(workflow)).not.toContain('$param')
    expect(workflow['3']?.inputs.seed).toBe(7)
  })
})

describe('loadTemplates', () => {
  let directory: string
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'comfy-templates-')) })
  afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

  it('reads the *.json files in name order and ignores other files', async () => {
    await writeFile(join(directory, 'b.json'), JSON.stringify({ ...textToImage(), model: 'b' }))
    await writeFile(join(directory, 'a.json'), JSON.stringify({ ...textToImage(), model: 'a' }))
    await writeFile(join(directory, 'notes.txt'), 'not a template')
    expect((await loadTemplates(directory)).map(template => template.file)).toEqual(['a.json', 'b.json'])
  })

  it('fails loud for a missing directory, an empty one, bad JSON, an oversized file, and an invalid template', async () => {
    await expect(loadTemplates(join(directory, 'missing'))).rejects.toThrow('cannot read the template directory')
    await expect(loadTemplates(directory)).rejects.toThrow('holds no *.json template')
    await writeFile(join(directory, 'bad.json'), '{ nope')
    await expect(loadTemplates(directory)).rejects.toThrow('template bad.json is not valid JSON')
    await writeFile(join(directory, 'bad.json'), JSON.stringify({ ...textToImage(), version: 3 }))
    await expect(loadTemplates(directory)).rejects.toThrow('template bad.json')
    await writeFile(join(directory, 'bad.json'), ' '.repeat(MAX_TEMPLATE_BYTES + 1))
    await expect(loadTemplates(directory)).rejects.toThrow('larger than')
  })

  it('rejects two templates of one kind for one model', async () => {
    await writeFile(join(directory, 'a.json'), JSON.stringify(textToImage()))
    await writeFile(join(directory, 'b.json'), JSON.stringify(textToImage()))
    await expect(loadTemplates(directory)).rejects.toThrow('templates a.json and b.json are both text-to-image for model "m"')
  })
})
