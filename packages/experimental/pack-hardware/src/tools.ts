/**
 * In-process read-only hardware EDA and datasheet tools backed by {@link HardwarePackService}.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/tools
 */

import { defineTool, type ToolDefinition } from '@moonweaveai/cantilune-tools'
import type { HardwarePackService } from './index.ts'

/** Registered tool name for KiCad ERC/DRC JSON report and BOM CSV checks. */
export const HARDWARE_KICAD_CHECK_TOOL = 'hardware_kicad_check'

/** Registered tool name for datasheet Markdown extraction and C register header generation. */
export const HARDWARE_DATASHEET_EXTRACT_TOOL = 'hardware_datasheet_extract'

/** All read-only model tool names registered by the hardware pack. */
export const HARDWARE_TOOL_NAMES = [HARDWARE_KICAD_CHECK_TOOL, HARDWARE_DATASHEET_EXTRACT_TOOL] as const

const JSON_OUTPUT = {
  schema: {
    type: 'object' as const,
    additionalProperties: false,
    properties: {
      json: { type: 'string' as const, required: true as const },
    },
  },
  render: (_args: Record<string, unknown>, value: { json: string }) => [{ type: 'text' as const, text: value.json }],
}

/**
 * Create the attested read-only model tools backed by `ctx.hardwarePack`.
 * @param service - mounted hardware pack service.
 * @returns tool definitions ready for `ctx.tools.register()`.
 */
export function createHardwareTools(service: HardwarePackService): readonly ToolDefinition[] {
  const kicadCheckTool = defineTool({
    name: HARDWARE_KICAD_CHECK_TOOL,
    description: 'Parse and validate a KiCad ERC JSON report, KiCad DRC JSON report, or KiCad BOM CSV.',
    parameters: {
      kind: { type: 'string', required: true, enum: ['erc', 'drc', 'bom'], description: 'KiCad artifact kind to validate.' },
      content: { type: 'string', required: true, description: 'Raw ERC/DRC JSON text or BOM CSV text.' },
    },
    output: JSON_OUTPUT,
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const result = args.kind === 'erc'
        ? service.parseErc(args.content)
        : args.kind === 'drc'
          ? service.parseDrc(args.content)
          : service.validateBom(args.content)
      return Promise.resolve({ json: JSON.stringify(result) })
    },
  })

  const datasheetExtractTool = defineTool({
    name: HARDWARE_DATASHEET_EXTRACT_TOOL,
    description: 'Extract a structured register and pin specification from datasheet Markdown and optionally emit a C register header.',
    parameters: {
      markdown: { type: 'string', required: true, description: 'Datasheet Markdown text.' },
      sourceFile: { type: 'string', required: true, description: 'Relative path or filename identifying the datasheet source.' },
      emitHeader: { type: 'boolean', description: 'When true, also emit a generated C register header string.' },
    },
    output: JSON_OUTPUT,
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const spec = service.parseDatasheet(args.markdown, args.sourceFile)
      const header = args.emitHeader === true ? service.generateRegisterHeader(spec) : undefined
      return Promise.resolve({ json: JSON.stringify(header === undefined ? { spec } : { spec, header }) })
    },
  })

  return [kicadCheckTool, datasheetExtractTool]
}
