/**
 * Workflow templates: ComfyUI API-format graphs stored as data files, validated at load, and instantiated with
 * request values. A template never contains executable code; its only dynamic parts are `{"$param": name}` values.
 * @module @moonweaveai/cantilune-experimental-media-comfyui/template
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

/** Template kinds, each served by one media operation. */
export const TEMPLATE_KINDS = ['text-to-image', 'image-to-image', 'inpainting'] as const

/** One template kind. */
export type TemplateKind = (typeof TEMPLATE_KINDS)[number]

/** Parameters a template can name. */
export const TEMPLATE_PARAMS = ['prompt', 'seed', 'width', 'height', 'count', 'image', 'mask'] as const

/** One parameter name. */
export type TemplateParam = (typeof TEMPLATE_PARAMS)[number]

/** Parameters each kind must use, and the further ones it may use. */
interface KindParams {
  readonly required: readonly TemplateParam[]
  readonly optional: readonly TemplateParam[]
}

const KIND_PARAMS: Readonly<Record<TemplateKind, KindParams>> = {
  'text-to-image': { required: ['prompt', 'width', 'height', 'count'], optional: ['seed'] },
  'image-to-image': { required: ['prompt', 'image'], optional: ['seed'] },
  inpainting: { required: ['prompt', 'image', 'mask'], optional: ['seed'] },
}

/** Largest template file this package reads, in bytes; a larger file is a configuration mistake. */
export const MAX_TEMPLATE_BYTES = 1024 * 1024

/** A JSON value a node input can hold. */
export type InputValue = string | number | boolean | null | readonly InputValue[]

/** A node input: a JSON value, or a parameter filled at instantiation. */
export type TemplateInput = InputValue | { readonly $param: TemplateParam }

/** One node of a template graph. */
export interface TemplateNode {
  readonly class_type: string
  readonly inputs: Readonly<Record<string, TemplateInput>>
  readonly _meta?: Readonly<Record<string, unknown>> | undefined
}

/** A node of an instantiated workflow; every input is a JSON value. */
export interface WorkflowNode {
  readonly class_type: string
  readonly inputs: Readonly<Record<string, InputValue>>
  readonly _meta?: Readonly<Record<string, unknown>> | undefined
}

/** An API-format workflow ready for `POST /prompt`, keyed by node id. */
export type Workflow = Readonly<Record<string, WorkflowNode>>

/** A validated template. */
export interface ComfyTemplate {
  /** File name the template was read from, used in messages. */
  readonly file: string
  /** Model id the template belongs to. Templates that share it form one media model. */
  readonly model: string
  readonly kind: TemplateKind
  /** Accepted `WIDTHxHEIGHT` sizes. Present for `text-to-image` only. */
  readonly sizes: readonly string[]
  /** Id of the node whose images are the result. */
  readonly output: string
  readonly nodes: Readonly<Record<string, TemplateNode>>
}

/** Values filled into a template; a parameter the kind does not use is absent. */
export type TemplateValues = Readonly<Partial<Record<TemplateParam, string | number>>>

const modelId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u)

const fileSchema = z.object({
  version: z.literal(1),
  model: modelId,
  kind: z.enum(TEMPLATE_KINDS),
  sizes: z.array(z.string().regex(/^[1-9]\d*x[1-9]\d*$/u)).default([]),
  output: z.string().min(1),
  workflow: z.record(z.string().min(1), z.object({
    class_type: z.string().min(1),
    inputs: z.record(z.string(), z.unknown()),
    _meta: z.record(z.string(), z.unknown()).optional(),
  }).strict()),
}).strict()

function isParam(value: string): value is TemplateParam {
  return (TEMPLATE_PARAMS as readonly string[]).includes(value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

interface Walk {
  readonly fail: (message: string) => never
  readonly nodes: ReadonlySet<string>
  readonly allowed: ReadonlySet<TemplateParam>
  readonly used: Set<TemplateParam>
}

function checkInput(value: unknown, where: string, walk: Walk): TemplateInput {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    const [target, slot] = value as readonly unknown[]
    if (value.length === 2 && typeof target === 'string' && Number.isInteger(slot) && !walk.nodes.has(target)) {
      walk.fail(`${where} links to node "${target}", which does not exist.`)
    }
    return value.map((item, index) => {
      const checked = checkInput(item, `${where}[${index}]`, walk)
      if (isPlainObject(checked)) walk.fail(`${where}[${index}] must not hold a parameter inside a list.`)
      return checked
    })
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value)
    const name = value.$param
    if (keys.length !== 1 || typeof name !== 'string') walk.fail(`${where} is an object; only {"$param": name} objects are allowed.`)
    if (!isParam(name)) walk.fail(`${where} names unknown parameter "${name}".`)
    const param = name
    if (!walk.allowed.has(param)) walk.fail(`${where} uses parameter "${param}", which this kind does not take.`)
    walk.used.add(param)
    return { $param: param }
  }
  return walk.fail(`${where} is not a JSON value.`)
}

/**
 * Validate one template document.
 * @param document - parsed JSON of a template file.
 * @param file - file name, used in messages.
 * @returns the validated template.
 * @throws Error naming the file and the first problem: unknown fields, a kind without its required parameters,
 *   a parameter the kind does not take, a link to a missing node, or a missing output node.
 */
export function parseTemplate(document: unknown, file: string): ComfyTemplate {
  const fail = (message: string): never => { throw new Error(`media-comfyui: template ${file}: ${message}`) }
  const parsed = fileSchema.safeParse(document)
  if (!parsed.success) {
    const issue = parsed.error.issues[0] as (typeof parsed.error.issues)[number]
    return fail(`\`${issue.path.join('.') || 'document'}\` ${issue.message}`)
  }
  const { kind, model, sizes, output, workflow } = parsed.data
  const { required, optional } = KIND_PARAMS[kind]
  if (kind === 'text-to-image' && sizes.length === 0) fail('`sizes` must list at least one WIDTHxHEIGHT size for text-to-image.')
  if (kind !== 'text-to-image' && sizes.length > 0) fail('`sizes` applies to text-to-image only.')
  if (workflow[output] === undefined) fail(`\`output\` names node "${output}", which does not exist.`)
  const walk: Walk = { fail, nodes: new Set(Object.keys(workflow)), allowed: new Set([...required, ...optional]), used: new Set() }
  const nodes: Record<string, TemplateNode> = {}
  for (const [id, node] of Object.entries(workflow)) {
    const inputs: Record<string, TemplateInput> = {}
    for (const [key, value] of Object.entries(node.inputs)) inputs[key] = checkInput(value, `node "${id}" input "${key}"`, walk)
    nodes[id] = { class_type: node.class_type, inputs, ...node._meta === undefined ? {} : { _meta: node._meta } }
  }
  const missing = required.find(param => !walk.used.has(param))
  if (missing !== undefined) fail(`${kind} must use parameter "${missing}".`)
  return { file, model, kind, sizes, output, nodes }
}

/**
 * Fill a template's parameters.
 * @param template - validated template.
 * @param values - value of every parameter the kind uses; a parameter left out is an error.
 * @returns an API-format workflow whose inputs are all JSON values.
 * @throws Error when the template uses a parameter that `values` lacks.
 */
export function instantiate(template: ComfyTemplate, values: TemplateValues): Workflow {
  const fill = (input: TemplateInput): InputValue => {
    if (input !== null && typeof input === 'object' && !Array.isArray(input) && '$param' in input) {
      const value = values[input.$param]
      if (value === undefined) throw new Error(`media-comfyui: template ${template.file} needs a value for "${input.$param}".`)
      return value
    }
    return input as InputValue
  }
  const workflow: Record<string, WorkflowNode> = {}
  for (const [id, node] of Object.entries(template.nodes)) {
    const inputs: Record<string, InputValue> = {}
    for (const [key, input] of Object.entries(node.inputs)) inputs[key] = fill(input)
    workflow[id] = { class_type: node.class_type, inputs, ...node._meta === undefined ? {} : { _meta: node._meta } }
  }
  return workflow
}

/** Directory of the templates this package ships, next to `src` and `lib`. */
export const BUNDLED_TEMPLATE_DIRECTORY = fileURLToPath(new URL('../templates/', import.meta.url))

/**
 * Read and validate every `*.json` file of a directory.
 * @param directory - absolute directory of template files.
 * @returns the templates in file-name order.
 * @throws Error when the directory cannot be read, holds no template, a file is oversized, not JSON, or invalid, or
 *   two templates of one model have the same kind.
 */
export async function loadTemplates(directory: string): Promise<readonly ComfyTemplate[]> {
  let names: string[]
  try {
    names = (await readdir(directory)).filter(name => name.endsWith('.json')).sort()
  } catch (error) {
    throw new Error(`media-comfyui: cannot read the template directory: ${String(error)}`, { cause: error })
  }
  if (names.length === 0) throw new Error('media-comfyui: the template directory holds no *.json template.')
  const templates: ComfyTemplate[] = []
  for (const name of names) {
    const path = join(directory, name)
    if ((await stat(path)).size > MAX_TEMPLATE_BYTES) throw new Error(`media-comfyui: template ${name} is larger than ${MAX_TEMPLATE_BYTES} bytes.`)
    const text = await readFile(path, 'utf8')
    let document: unknown
    try {
      document = JSON.parse(text)
    } catch (error) {
      throw new Error(`media-comfyui: template ${name} is not valid JSON.`, { cause: error })
    }
    templates.push(parseTemplate(document, name))
  }
  const seen = new Map<string, string>()
  for (const template of templates) {
    const key = `${template.model}\u0000${template.kind}`
    const earlier = seen.get(key)
    if (earlier !== undefined) {
      throw new Error(`media-comfyui: templates ${earlier} and ${template.file} are both ${template.kind} for model "${template.model}".`)
    }
    seen.set(key, template.file)
  }
  return templates
}

/** The templates of one model, one per kind. */
export interface ModelTemplates {
  readonly 'text-to-image'?: ComfyTemplate
  readonly 'image-to-image'?: ComfyTemplate
  readonly inpainting?: ComfyTemplate
}

/**
 * Group templates by model id.
 * @param templates - validated templates with at most one per model and kind.
 * @returns templates per model id, in first-seen order.
 */
export function groupByModel(templates: readonly ComfyTemplate[]): ReadonlyMap<string, ModelTemplates> {
  const groups = new Map<string, Partial<Record<TemplateKind, ComfyTemplate>>>()
  for (const template of templates) {
    const group = groups.get(template.model) ?? {}
    group[template.kind] = template
    groups.set(template.model, group)
  }
  return groups
}
