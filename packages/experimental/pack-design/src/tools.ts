/**
 * Model tools registered by the design pack:
 * - `design_tokens_validate`: W3C DTCG parser, validator, alias resolver, and CSS/JSON exporter.
 * - `design_contrast_check`: WCAG 2.1 AA/AAA and APCA Lc color contrast checker.
 * - `design_svg_check`: SVG structural, security, `viewBox`, `currentColor`, and SVGO-readiness inspector.
 * @module @moonweaveai/cantilune-experimental-pack-design/tools
 */

import { defineTool, type ToolDefinition } from '@moonweaveai/cantilune-tools'
import type { ResolvedConfig, WcagLevel } from './config.ts'
import { checkContrastBatch, type ContrastPairInput } from './contrast.ts'
import { PackDesignError } from './errors.ts'
import { checkSvgAsset } from './svg.ts'
import { exportTokensToCss, exportTokensToJson, parseDtcgJson } from './tokens.ts'

/** Registered tool name for DTCG token validation and export. */
export const DESIGN_TOKENS_TOOL = 'design_tokens_validate'

/** Registered tool name for WCAG 2.1 and APCA contrast checking. */
export const DESIGN_CONTRAST_TOOL = 'design_contrast_check'

/** Registered tool name for SVG asset and SVGO hygiene inspection. */
export const DESIGN_SVG_TOOL = 'design_svg_check'

/** All read-only model tool names registered by the design pack. */
export const DESIGN_TOOL_NAMES = [DESIGN_TOKENS_TOOL, DESIGN_CONTRAST_TOOL, DESIGN_SVG_TOOL] as const

const EXPORT_FORMATS = ['none', 'css', 'json', 'both'] as const
const CONTRAST_ROLES = ['normal-text', 'large-text', 'ui-component'] as const
const WCAG_LEVELS = ['AA', 'AAA'] as const

/**
 * Build the `design_tokens_validate` tool bound to validated pack limits and defaults.
 * @param config - resolved design pack configuration.
 * @returns the tool definition.
 */
export function createTokensValidateTool(config: ResolvedConfig): ToolDefinition {
  return defineTool({
    name: DESIGN_TOKENS_TOOL,
    description: [
      'Parse and validate a W3C Design Tokens Community Group (DTCG) JSON document ($value, $type, group inheritance, and {alias} resolution with cycle detection).',
      'Optionally export resolved tokens as CSS custom properties (`css`), flat resolved JSON (`json`), or `both`.',
    ].join(' '),
    parameters: {
      tokensJson: { type: 'string', required: true, description: 'Raw UTF-8 JSON text of the W3C DTCG token tree.' },
      exportFormat: { type: 'string', enum: EXPORT_FORMATS, description: 'Export format for resolved tokens; defaults to none.' },
      cssPrefix: { type: 'string', description: 'Optional CSS custom property prefix overriding the pack default.' },
      cssSelector: { type: 'string', description: 'Optional CSS selector wrapping exported custom properties; defaults to :root.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          valid: { type: 'boolean', required: true },
          total: { type: 'integer', required: true },
          aliases: { type: 'integer', required: true },
          issueCount: { type: 'integer', required: true },
          issues: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                severity: { type: 'string', required: true },
                code: { type: 'string', required: true },
                message: { type: 'string', required: true },
              },
            },
          },
          css: { type: 'string' },
          json: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ valid: value.valid, total: value.total, issueCount: value.issueCount }),
    },
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const prefix = args.cssPrefix ?? config.cssVariablePrefix
      if (!/^[a-z][a-z0-9-]*$/u.test(prefix)) {
        throw new PackDesignError(
          `Invalid cssPrefix "${prefix}": must start with a lowercase letter and contain only lowercase letters, digits, or hyphens.`,
          'DESIGN_TOKENS_INVALID',
        )
      }
      const result = parseDtcgJson(args.tokensJson, {
        maxTokenJsonBytes: config.maxTokenJsonBytes,
        maxTokenDepth: config.maxTokenDepth,
        maxAliasDepth: config.maxAliasDepth,
        maxTokens: config.maxTokens,
      })
      const format = args.exportFormat ?? 'none'
      const css = (format === 'css' || format === 'both') && result.tokens.length > 0
        ? exportTokensToCss(result.tokens, { prefix, selector: args.cssSelector })
        : undefined
      const json = (format === 'json' || format === 'both') && result.tokens.length > 0
        ? exportTokensToJson(result.tokens)
        : undefined
      return Promise.resolve({
        valid: result.valid,
        total: result.stats.total,
        aliases: result.stats.aliases,
        issueCount: result.issues.length,
        issues: result.issues.map(issue => ({
          path: issue.path,
          severity: issue.severity,
          code: issue.code,
          message: issue.message,
        })),
        ...(css !== undefined ? { css } : {}),
        ...(json !== undefined ? { json } : {}),
      })
    },
    presentCall: () => ({ card: 'generic', kind: 'other', title: 'Validate DTCG design tokens' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'DTCG tokens validated' },
  })
}

/**
 * Build the `design_contrast_check` tool bound to validated WCAG and APCA defaults.
 * @param config - resolved design pack configuration.
 * @returns the tool definition.
 */
export function createContrastCheckTool(config: ResolvedConfig): ToolDefinition {
  return defineTool({
    name: DESIGN_CONTRAST_TOOL,
    description: [
      'Check one or more foreground/background color pairs against WCAG 2.1 (AA/AAA) and APCA Lc thresholds.',
      'Reports exact contrast ratios, APCA Lc values, and every failing pair with remediation targets.',
    ].join(' '),
    parameters: {
      pairs: {
        type: 'array',
        required: true,
        description: 'Foreground/background color pairs to evaluate.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', description: 'Optional pair label such as text.primary on surface.default.' },
            foreground: { type: 'string', required: true, description: 'Foreground color (hex, rgb/rgba, or hsl/hsla).' },
            background: { type: 'string', required: true, description: 'Background color (hex, rgb/rgba, or hsl/hsla).' },
            role: { type: 'string', enum: CONTRAST_ROLES, description: 'Usage role; defaults to normal-text.' },
          },
        },
      },
      level: { type: 'string', enum: WCAG_LEVELS, description: 'WCAG 2.1 target level; defaults to pack config.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          passed: { type: 'boolean', required: true },
          total: { type: 'integer', required: true },
          failedCount: { type: 'integer', required: true },
          results: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                foregroundHex: { type: 'string', required: true },
                backgroundHex: { type: 'string', required: true },
                role: { type: 'string', required: true },
                wcagRatio: { type: 'number', required: true },
                wcagAA: { type: 'boolean', required: true },
                wcagAAA: { type: 'boolean', required: true },
                apcaLc: { type: 'number', required: true },
                apcaAbsLc: { type: 'number', required: true },
                apcaPassed: { type: 'boolean', required: true },
                passed: { type: 'boolean', required: true },
                failureReason: { type: 'string' },
              },
            },
          },
          failures: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                wcagRatio: { type: 'number', required: true },
                apcaLc: { type: 'number', required: true },
                failureReason: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ passed: value.passed, total: value.total, failedCount: value.failedCount }),
    },
    execute(args, exec) {
      exec.signal.throwIfAborted()
      if (args.pairs.length === 0) {
        throw new PackDesignError('design_contrast_check requires at least one color pair.', 'DESIGN_CONTRAST_INVALID_COLOR')
      }
      const level: WcagLevel = args.level ?? config.defaultWcagLevel
      const pairs: ContrastPairInput[] = args.pairs.map(pair => ({
        name: pair.name,
        foreground: pair.foreground,
        background: pair.background,
        role: pair.role,
      }))
      const batch = checkContrastBatch(pairs, {
        wcagLevel: level,
        minApcaBodyLc: config.minApcaBodyLc,
        minApcaLargeLc: config.minApcaLargeLc,
      })
      return Promise.resolve({
        passed: batch.passed,
        total: batch.total,
        failedCount: batch.failedCount,
        results: batch.results.map(item => ({
          name: item.name,
          foregroundHex: item.foregroundHex,
          backgroundHex: item.backgroundHex,
          role: item.role,
          wcagRatio: item.wcagRatio,
          wcagAA: item.wcagAA,
          wcagAAA: item.wcagAAA,
          apcaLc: item.apcaLc,
          apcaAbsLc: item.apcaAbsLc,
          apcaPassed: item.apcaPassed,
          passed: item.passed,
          ...(item.failureReason !== undefined ? { failureReason: item.failureReason } : {}),
        })),
        failures: batch.failures.map(item => ({
          name: item.name,
          wcagRatio: item.wcagRatio,
          apcaLc: item.apcaLc,
          failureReason: item.failureReason ?? 'Contrast below required threshold',
        })),
      })
    },
    presentCall: () => ({ card: 'generic', kind: 'other', title: 'Check color contrast (WCAG / APCA)' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Color contrast checked' },
  })
}

/**
 * Build the `design_svg_check` tool bound to validated SVG size and element limits.
 * @param config - resolved design pack configuration.
 * @returns the tool definition.
 */
export function createSvgCheckTool(config: ResolvedConfig): ToolDefinition {
  return defineTool({
    name: DESIGN_SVG_TOOL,
    description: [
      'Inspect an SVG vector asset for valid root and viewBox geometry, dimension aspect ratio, element count,',
      'security hygiene (no scripts, event handlers, or external URLs), SVGO editor-metadata bloat, and optional currentColor icon compliance.',
    ].join(' '),
    parameters: {
      svg: { type: 'string', required: true, description: 'Raw SVG markup string.' },
      requireCurrentColor: { type: 'boolean', description: 'When true, fail on hardcoded fill/stroke colors instead of currentColor.' },
      expectedViewBox: { type: 'string', description: 'Optional exact viewBox required (for example "0 0 24 24").' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          valid: { type: 'boolean', required: true },
          bytes: { type: 'integer', required: true },
          elementCount: { type: 'integer', required: true },
          svgoRecommended: { type: 'boolean', required: true },
          hasEditorMetadata: { type: 'boolean', required: true },
          hasHardcodedColors: { type: 'boolean', required: true },
          issues: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                severity: { type: 'string', required: true },
                code: { type: 'string', required: true },
                message: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ valid: value.valid, elementCount: value.elementCount, issues: value.issues.length }),
    },
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const checked = checkSvgAsset(args.svg, {
        maxSvgBytes: config.maxSvgBytes,
        maxSvgElements: config.maxSvgElements,
        requireCurrentColor: args.requireCurrentColor,
        expectedViewBox: args.expectedViewBox,
      })
      return Promise.resolve({
        valid: checked.valid,
        bytes: checked.metrics.bytes,
        elementCount: checked.metrics.elementCount,
        svgoRecommended: checked.metrics.svgoRecommended,
        hasEditorMetadata: checked.metrics.hasEditorMetadata,
        hasHardcodedColors: checked.metrics.hasHardcodedColors,
        issues: checked.issues.map(issue => ({
          severity: issue.severity,
          code: issue.code,
          message: issue.message,
        })),
      })
    },
    presentCall: () => ({ card: 'generic', kind: 'other', title: 'Check SVG asset hygiene' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'SVG asset checked' },
  })
}

/**
 * Create all three design pack model tools.
 * @param config - resolved design pack configuration.
 * @returns ordered tuple of tool definitions.
 */
export function createDesignTools(config: ResolvedConfig): readonly ToolDefinition[] {
  return [
    createTokensValidateTool(config),
    createContrastCheckTool(config),
    createSvgCheckTool(config),
  ]
}
