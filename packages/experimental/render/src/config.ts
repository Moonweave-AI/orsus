/**
 * Validated plugin configuration and the explicit `resolveSettings()` step that fills every omitted value.
 * @module @moonweaveai/dsh-experimental-render/config
 */

import z from '@moonweaveai/schemastery'
import {
  DEFAULT_DIAGNOSTIC_BYTES, DEFAULT_GRACE_MS, DEFAULT_LIMITS, DEFAULT_OPTION_VALUES, DEFAULT_OUTPUT_DIR, DEFAULT_RENDERERS,
  DEFAULT_LOOK, PLACEHOLDERS, RENDER_KINDS, RESERVED_ENV_PREFIX, SCRIPT_KINDS,
} from './defaults.ts'
import type {
  LookSettings, RenderCommandTemplate, RenderDefaults, RenderFormat, RenderKind, RenderLimits, RenderSettings, RenderWorldMode,
  RendererSpec,
} from './types.ts'

/** Largest timer delay the runtime accepts, in milliseconds. */
const MAX_DELAY_MS = 2_147_483_647
const MAX_STEPS = 4
const FORMATS: readonly RenderFormat[] = ['png', 'svg']

/** Command line overrides of one renderer in `cordis.yml`. */
export interface CommandsConfig {
  /** Argv templates run in order to produce a PNG; replaces the built-in steps. */
  png?: string[][] | undefined
  /** Argv templates run in order to produce an SVG; replaces the built-in steps. */
  svg?: string[][] | undefined
}

/** Per-kind overrides in `cordis.yml`; omitted fields keep the built-in value. */
export interface RendererConfig {
  /** Replacement argv templates per output format; a listed format replaces the built-in steps for it. */
  commands?: CommandsConfig | undefined
  /** Wall-clock limit for all steps of one render, in milliseconds. */
  timeoutMs?: number | undefined
  /** Largest accepted source in UTF-8 bytes. */
  maxSourceBytes?: number | undefined
  /** Largest accepted output file in bytes. */
  maxOutputBytes?: number | undefined
  /** Environment entries passed to every step, replacing the built-in entries. */
  env?: Record<string, string> | undefined
}

/** Limit overrides in `cordis.yml`. */
export interface LimitsConfig {
  /** Largest `width` or `height` in pixels. */
  maxDimension?: number | undefined
  /** Largest `dpi`. */
  maxDpi?: number | undefined
  /** Largest `scale`. */
  maxScale?: number | undefined
  /** Most pages one request may rasterize. */
  maxPages?: number | undefined
}

/** Option default overrides in `cordis.yml`. */
export interface DefaultsConfig {
  /** Default output format. */
  format?: RenderFormat | undefined
  /** Default raster width in pixels. */
  width?: number | undefined
  /** Default raster height in pixels. */
  height?: number | undefined
  /** Default scale factor. */
  scale?: number | undefined
  /** Default rasterization resolution. */
  dpi?: number | undefined
  /** Default CSS background color. */
  background?: string | undefined
}

/** Browser viewport overrides in `cordis.yml`. */
export interface ViewportConfig {
  /** Viewport width in pixels for URL targets. */
  width?: number | undefined
  /** Viewport height in pixels for URL targets. */
  height?: number | undefined
}

/** `look` overrides in `cordis.yml`. */
export interface LookConfig {
  /** Largest edge in pixels of a returned image; `size` cannot exceed it. */
  maxEdge?: number | undefined
  /** Largest encoded size in bytes of a returned image. */
  maxBytes?: number | undefined
  /** Largest file in bytes read from the workspace. */
  maxSourceBytes?: number | undefined
  /** Rounds the `check-your-visual-work` skill allows before it stops. */
  maxRounds?: number | undefined
  /** Wall-clock limit for one call in milliseconds. */
  timeoutMs?: number | undefined
  /** Milliseconds a URL page keeps rendering after its load event before the screenshot. */
  settleMs?: number | undefined
  /** Browser viewport for URL targets. */
  viewport?: ViewportConfig | undefined
}

/** Deployment configuration of `@moonweaveai/dsh-experimental-render`. */
export interface Config {
  /**
   * `'binding'` uses only worlds registered with `registerWorld()`;
   * `'realm'` uses the `fs` and `subprocess` seams of the plugin's own realm.
   */
  world?: RenderWorldMode | undefined
  /** Workspace-relative directory receiving sources and outputs. */
  outputDir?: string | undefined
  /** Milliseconds a terminated renderer gets before force kill. */
  graceMs?: number | undefined
  /** Bytes of renderer stdout and stderr kept for diagnostics. */
  diagnosticBytes?: number | undefined
  /** Request-independent limits. */
  limits?: LimitsConfig | undefined
  /** Option defaults. */
  defaults?: DefaultsConfig | undefined
  /** Settings of the `look` tool. */
  look?: LookConfig | undefined
  /** Renderer overrides keyed by kind. */
  renderers?: Record<string, RendererConfig> | undefined
}

/** Config as written in `cordis.yml`. */
export type ConfigInput = Config

const rendererConfig: z<RendererConfig> = z.object({
  commands: z.union([z.object({
    png: z.union([z.array(z.array(z.string())), z.const(undefined)]),
    svg: z.union([z.array(z.array(z.string())), z.const(undefined)]),
  }), z.const(undefined)]),
  timeoutMs: z.union([z.number(), z.const(undefined)]),
  maxSourceBytes: z.union([z.number(), z.const(undefined)]),
  maxOutputBytes: z.union([z.number(), z.const(undefined)]),
  env: z.union([z.dict(z.string()), z.const(undefined)]),
})

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  world: z.union([z.const('binding'), z.const('realm'), z.const(undefined)]),
  outputDir: z.union([z.string(), z.const(undefined)]),
  graceMs: z.union([z.number(), z.const(undefined)]),
  diagnosticBytes: z.union([z.number(), z.const(undefined)]),
  limits: z.union([z.object({
    maxDimension: z.union([z.number(), z.const(undefined)]),
    maxDpi: z.union([z.number(), z.const(undefined)]),
    maxScale: z.union([z.number(), z.const(undefined)]),
    maxPages: z.union([z.number(), z.const(undefined)]),
  }), z.const(undefined)]),
  defaults: z.union([z.object({
    format: z.union([z.const('png'), z.const('svg'), z.const(undefined)]),
    width: z.union([z.number(), z.const(undefined)]),
    height: z.union([z.number(), z.const(undefined)]),
    scale: z.union([z.number(), z.const(undefined)]),
    dpi: z.union([z.number(), z.const(undefined)]),
    background: z.union([z.string(), z.const(undefined)]),
  }), z.const(undefined)]),
  look: z.union([z.object({
    maxEdge: z.union([z.number(), z.const(undefined)]),
    maxBytes: z.union([z.number(), z.const(undefined)]),
    maxSourceBytes: z.union([z.number(), z.const(undefined)]),
    maxRounds: z.union([z.number(), z.const(undefined)]),
    timeoutMs: z.union([z.number(), z.const(undefined)]),
    settleMs: z.union([z.number(), z.const(undefined)]),
    viewport: z.union([z.object({
      width: z.union([z.number(), z.const(undefined)]),
      height: z.union([z.number(), z.const(undefined)]),
    }), z.const(undefined)]),
  }), z.const(undefined)]),
  renderers: z.union([z.dict(rendererConfig), z.const(undefined)]),
})

function fail(message: string): never {
  throw new Error(`render: ${message}`)
}

function checkKeys(where: string, value: object, allowed: readonly string[]): void {
  const unknown = Object.keys(value).find(key => !allowed.includes(key))
  if (unknown !== undefined) fail(`unknown config key "${where}${unknown}"`)
}

function positiveInt(where: string, value: number, max: number): number {
  if (!Number.isInteger(value) || value < 1 || value > max) fail(`\`${where}\` must be an integer from 1 to ${max}`)
  return value
}

function positiveNumber(where: string, value: number, max: number): number {
  if (!Number.isFinite(value) || value <= 0 || value > max) fail(`\`${where}\` must be a number above 0 and at most ${max}`)
  return value
}

function resolveOutputDir(value: string): string {
  const segments = value.split('/')
  if (value === '' || value.startsWith('/') || value.includes('\\') || value.includes('\0') || segments.some(segment => segment === '..' || segment === '' || segment === '.')) {
    fail('`outputDir` must be a workspace-relative path without empty, `.`, or `..` segments')
  }
  return value
}

function checkTemplate(where: string, template: RenderCommandTemplate): void {
  if (template.length === 0 || template.some(arg => arg === '')) fail(`\`${where}\` must be a non-empty argv of non-empty strings`)
  const program = template[0] as string
  if (program.includes('{')) fail(`\`${where}\` must name its program literally, not a placeholder`)
  for (const arg of template) {
    for (const match of arg.matchAll(/\{([^{}]*)\}/gu)) {
      const placeholder = match[1] as string
      if (!PLACEHOLDERS.includes(placeholder)) fail(`\`${where}\` uses unknown placeholder "{${placeholder}}"; known: ${PLACEHOLDERS.join(', ')}`)
    }
  }
}

function checkCommands(kind: RenderKind, commands: RendererSpec['commands']): void {
  // An override can only replace a built-in format list, so every kind keeps at least one format.
  for (const format of FORMATS.filter(candidate => commands[candidate] !== undefined)) {
    const steps = commands[format] as readonly RenderCommandTemplate[]
    const where = `renderers.${kind}.commands.${format}`
    if (steps.length === 0 || steps.length > MAX_STEPS) fail(`\`${where}\` must list 1 to ${MAX_STEPS} steps`)
    steps.forEach((step, index) => { checkTemplate(`${where}[${index}]`, step) })
    const text = steps.flat().join('\n')
    if (!text.includes('{input}') && !text.includes('{intermediate}')) fail(`\`${where}\` must pass the source with {input}`)
    if (!SCRIPT_KINDS.includes(kind) && !text.includes('{output}') && !text.includes('{outputStem}')) fail(`\`${where}\` must write the result to {output} or {outputStem}`)
    if (text.includes('{intermediate}') && steps.length < 2) fail(`\`${where}\` uses {intermediate} without an earlier step that produces it`)
  }
}

const CREDENTIAL_NAME = /KEY|PASSWORD|SECRET|TOKEN/iu

function checkEnv(where: string, env: Readonly<Record<string, string>>): void {
  for (const [name, value] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)) fail(`\`${where}\` name "${name}" is not a valid environment variable name`)
    if (name.toUpperCase().startsWith(RESERVED_ENV_PREFIX) || name.toUpperCase().startsWith('DSH_')) fail(`\`${where}\` name "${name}" is reserved`)
    if (CREDENTIAL_NAME.test(name)) fail(`\`${where}\` name "${name}" looks like a credential; credentials never enter an environment`)
    if (typeof value !== 'string' || value.includes('\0')) fail(`\`${where}.${name}\` must be a string without NUL`)
  }
}

function resolveRenderer(kind: RenderKind, override: RendererConfig | undefined): RendererSpec {
  const base = DEFAULT_RENDERERS[kind]
  if (override === undefined) return base
  checkKeys(`renderers.${kind}.`, override, ['commands', 'timeoutMs', 'maxSourceBytes', 'maxOutputBytes', 'env'])
  if (override.commands !== undefined) checkKeys(`renderers.${kind}.commands.`, override.commands, FORMATS)
  const commands = {
    ...base.commands,
    ...override.commands?.png === undefined ? {} : { png: override.commands.png },
    ...override.commands?.svg === undefined ? {} : { svg: override.commands.svg },
  }
  checkCommands(kind, commands)
  const env = override.env ?? base.env
  checkEnv(`renderers.${kind}.env`, env)
  return {
    commands,
    timeoutMs: positiveInt(`renderers.${kind}.timeoutMs`, override.timeoutMs ?? base.timeoutMs, MAX_DELAY_MS),
    maxSourceBytes: positiveInt(`renderers.${kind}.maxSourceBytes`, override.maxSourceBytes ?? base.maxSourceBytes, Number.MAX_SAFE_INTEGER),
    maxOutputBytes: positiveInt(`renderers.${kind}.maxOutputBytes`, override.maxOutputBytes ?? base.maxOutputBytes, Number.MAX_SAFE_INTEGER),
    env,
  }
}

function resolveLook(config: LookConfig | undefined): LookSettings {
  if (config !== undefined) checkKeys('look.', config, ['maxEdge', 'maxBytes', 'maxSourceBytes', 'maxRounds', 'timeoutMs', 'settleMs', 'viewport'])
  if (config?.viewport !== undefined) checkKeys('look.viewport.', config.viewport, ['width', 'height'])
  return {
    maxEdge: positiveInt('look.maxEdge', config?.maxEdge ?? DEFAULT_LOOK.maxEdge, 16384),
    maxBytes: positiveInt('look.maxBytes', config?.maxBytes ?? DEFAULT_LOOK.maxBytes, Number.MAX_SAFE_INTEGER),
    maxSourceBytes: positiveInt('look.maxSourceBytes', config?.maxSourceBytes ?? DEFAULT_LOOK.maxSourceBytes, Number.MAX_SAFE_INTEGER),
    maxRounds: positiveInt('look.maxRounds', config?.maxRounds ?? DEFAULT_LOOK.maxRounds, 20),
    timeoutMs: positiveInt('look.timeoutMs', config?.timeoutMs ?? DEFAULT_LOOK.timeoutMs, MAX_DELAY_MS),
    settleMs: positiveInt('look.settleMs', config?.settleMs ?? DEFAULT_LOOK.settleMs, 60_000),
    viewport: {
      width: positiveInt('look.viewport.width', config?.viewport?.width ?? DEFAULT_LOOK.viewport.width, 16384),
      height: positiveInt('look.viewport.height', config?.viewport?.height ?? DEFAULT_LOOK.viewport.height, 16384),
    },
  }
}

/**
 * Validate the loaded configuration and fill every omitted value with its built-in default.
 * This is the only place defaults apply; request-level defaults follow in `resolveRequest()`.
 * @param config - configuration as loaded from `cordis.yml`.
 * @returns frozen, fully specified settings.
 * @throws Error naming the offending key when a value is invalid, unknown, or names a credential.
 */
export function resolveSettings(config: Config): RenderSettings {
  checkKeys('', config, ['world', 'outputDir', 'graceMs', 'diagnosticBytes', 'limits', 'defaults', 'look', 'renderers'])
  if (config.limits !== undefined) checkKeys('limits.', config.limits, ['maxDimension', 'maxDpi', 'maxScale', 'maxPages'])
  if (config.defaults !== undefined) checkKeys('defaults.', config.defaults, ['format', 'width', 'height', 'scale', 'dpi', 'background'])
  const overrides = config.renderers ?? {}
  for (const key of Object.keys(overrides)) {
    if (!RENDER_KINDS.includes(key as RenderKind)) fail(`unknown renderer "${key}"; known: ${RENDER_KINDS.join(', ')}`)
  }
  const limits: RenderLimits = {
    maxDimension: positiveInt('limits.maxDimension', config.limits?.maxDimension ?? DEFAULT_LIMITS.maxDimension, 16384),
    maxDpi: positiveInt('limits.maxDpi', config.limits?.maxDpi ?? DEFAULT_LIMITS.maxDpi, 2400),
    maxScale: positiveNumber('limits.maxScale', config.limits?.maxScale ?? DEFAULT_LIMITS.maxScale, 16),
    maxPages: positiveInt('limits.maxPages', config.limits?.maxPages ?? DEFAULT_LIMITS.maxPages, 64),
  }
  const defaults: RenderDefaults = {
    format: config.defaults?.format ?? DEFAULT_OPTION_VALUES.format,
    width: positiveInt('defaults.width', config.defaults?.width ?? DEFAULT_OPTION_VALUES.width, limits.maxDimension),
    height: positiveInt('defaults.height', config.defaults?.height ?? DEFAULT_OPTION_VALUES.height, limits.maxDimension),
    scale: positiveNumber('defaults.scale', config.defaults?.scale ?? DEFAULT_OPTION_VALUES.scale, limits.maxScale),
    dpi: positiveInt('defaults.dpi', config.defaults?.dpi ?? DEFAULT_OPTION_VALUES.dpi, limits.maxDpi),
    background: config.defaults?.background ?? DEFAULT_OPTION_VALUES.background,
  }
  if (!FORMATS.includes(defaults.format)) fail('`defaults.format` must be "png" or "svg"')
  if (!/^[#A-Za-z0-9(),.%\s-]{1,64}$/u.test(defaults.background)) fail('`defaults.background` must be a CSS color of at most 64 plain characters')
  const renderers = Object.fromEntries(
    RENDER_KINDS.map(kind => [kind, resolveRenderer(kind, overrides[kind])]),
  ) as Record<RenderKind, RendererSpec>
  return {
    world: config.world ?? 'binding',
    outputDir: resolveOutputDir(config.outputDir ?? DEFAULT_OUTPUT_DIR),
    graceMs: positiveInt('graceMs', config.graceMs ?? DEFAULT_GRACE_MS, MAX_DELAY_MS),
    diagnosticBytes: positiveInt('diagnosticBytes', config.diagnosticBytes ?? DEFAULT_DIAGNOSTIC_BYTES, 1024 * 1024),
    limits,
    defaults,
    look: resolveLook(config.look),
    renderers,
  }
}
