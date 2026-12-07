/**
 * Waveform MCP stdio server over a {@link WaveformService}: exposes read-only tools to open VCD, SPICE raw,
 * and FST waveform files, list hierarchical signals, inspect transition windows around timestamps or
 * assertion failures, measure setup/hold margins, propagation delays, and frequencies, and export WaveDrom
 * JSON specs for `render`.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/waveform/mcp-server
 */

import { McpServer, type CallToolResult } from '@modelcontextprotocol/server'
import { StdioServerTransport, serveStdio, type StdioServerHandle } from '@modelcontextprotocol/server/stdio'
import type { Readable, Writable } from 'node:stream'
import { z } from 'zod'
import { Config, resolveConfig } from '../config.ts'
import { PackHardwareError } from '../errors.ts'
import { WaveformServiceImpl, type WaveformService } from './service.ts'
import type { FstAdapterPort } from './types.ts'

/** Environment variable holding optional JSON configuration validated by {@link Config}. */
export const MCP_CONFIG_ENV = 'DSH_HARDWARE_WAVEFORM_MCP_CONFIG'

function jsonResult(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] }
}

async function guarded(run: () => unknown): Promise<CallToolResult> {
  try {
    return jsonResult(await run())
  } catch (error: unknown) {
    if (!(error instanceof PackHardwareError)) throw error
    return { content: [{ type: 'text', text: `${error.code}: ${error.message}` }], isError: true }
  }
}

/**
 * Create the waveform MCP server over a {@link WaveformService}. Every tool is read-only and maps
 * {@link PackHardwareError} failures to MCP tool errors.
 * @param service - waveform inspection service.
 * @returns configured MCP server, not yet connected to a transport.
 */
export function createWaveformMcpServer(service: WaveformService): McpServer {
  const server = new McpServer({ name: 'hardware-waveform', version: '1.0.0' }, { capabilities: { tools: {} } })
  const readOnly = { readOnlyHint: true, openWorldHint: false }

  server.registerTool('waveform_open', {
    title: 'Open a waveform trace file',
    description: 'Open a VCD, SPICE raw (.raw), or FST waveform file and return a handle with time bounds and signal count.',
    inputSchema: z.object({
      path: z.string().min(1).describe('Path to the waveform file.'),
      format: z.enum(['vcd', 'spice-raw', 'fst']).optional().describe('Optional container format override.'),
    }),
    annotations: readOnly,
  }, args => guarded(() => service.openFile(args.path, args.format)))

  server.registerTool('waveform_list_signals', {
    title: 'List waveform signals',
    description: 'List declared signals with hierarchical scope paths, bit widths, variable types, and sample counts.',
    inputSchema: z.object({
      handle: z.string().min(1).describe('Handle returned by waveform_open.'),
      filter: z.string().optional().describe('Optional case-insensitive substring matched against signal paths.'),
    }),
    annotations: readOnly,
  }, args => guarded(() => service.listSignals(args.handle, args.filter)))

  server.registerTool('waveform_find_transitions', {
    title: 'Find signal transitions in a window',
    description: 'Find value transitions in an explicit window or centered around a timestamp or assertion failure signal.',
    inputSchema: z.object({
      handle: z.string().min(1).describe('Handle returned by waveform_open.'),
      centerTimePs: z.number().optional().describe('Center time in picoseconds.'),
      windowPs: z.number().nonnegative().optional().describe('Half-window around centerTimePs or assertion trigger in picoseconds.'),
      startTimePs: z.number().optional().describe('Explicit window start in picoseconds.'),
      endTimePs: z.number().optional().describe('Explicit window end in picoseconds.'),
      assertionSignal: z.string().optional().describe('Signal path whose trigger value marks an assertion failure.'),
      assertionValue: z.string().optional().describe('Trigger value on assertionSignal (defaults to "1").'),
      signals: z.array(z.string()).optional().describe('Optional signal paths to inspect.'),
      threshold: z.number().optional().describe('Optional analog threshold for edge classification.'),
    }),
    annotations: readOnly,
  }, args => guarded(() => service.findTransitions(args.handle, args)))

  server.registerTool('waveform_measure_setup_hold', {
    title: 'Measure setup and hold margins',
    description: 'Check setup and hold margins of a data signal relative to every active edge of a clock signal and report violations.',
    inputSchema: z.object({
      handle: z.string().min(1).describe('Handle returned by waveform_open.'),
      clockSignal: z.string().min(1).describe('Hierarchical clock signal path.'),
      dataSignal: z.string().min(1).describe('Hierarchical data signal path.'),
      clockEdge: z.enum(['rising', 'falling']).describe('Active clock edge polarity.'),
      requiredSetupPs: z.number().nonnegative().describe('Required setup time before active clock edge in picoseconds.'),
      requiredHoldPs: z.number().nonnegative().describe('Required hold time after active clock edge in picoseconds.'),
      startTimePs: z.number().optional().describe('Optional start bound in picoseconds.'),
      endTimePs: z.number().optional().describe('Optional end bound in picoseconds.'),
      threshold: z.number().optional().describe('Optional analog voltage threshold.'),
      ignoreSimultaneousAtClockEdge: z.boolean().optional().describe('Ignore data transitions at the exact clock timestamp (default true).'),
    }),
    annotations: readOnly,
  }, args => guarded(() => service.measureSetupHold(args.handle, args)))

  server.registerTool('waveform_measure_delay', {
    title: 'Measure propagation delay',
    description: 'Measure propagation delays from edges on a source signal to subsequent edges on a destination signal.',
    inputSchema: z.object({
      handle: z.string().min(1).describe('Handle returned by waveform_open.'),
      fromSignal: z.string().min(1).describe('Source signal path.'),
      toSignal: z.string().min(1).describe('Destination signal path.'),
      fromEdge: z.enum(['rising', 'falling', 'change']).optional().describe('Edge matched on fromSignal.'),
      toEdge: z.enum(['rising', 'falling', 'change']).optional().describe('Edge matched on toSignal.'),
      maxDelayPs: z.number().nonnegative().optional().describe('Maximum pairing delay in picoseconds.'),
      threshold: z.number().optional().describe('Optional analog crossing threshold.'),
    }),
    annotations: readOnly,
  }, args => guarded(() => service.measurePropagationDelay(args.handle, args)))

  server.registerTool('waveform_measure_frequency', {
    title: 'Measure signal period and frequency',
    description: 'Measure consecutive period statistics and mean frequency in Hertz for a digital or analog signal.',
    inputSchema: z.object({
      handle: z.string().min(1).describe('Handle returned by waveform_open.'),
      signal: z.string().min(1).describe('Signal path to measure.'),
      edge: z.enum(['rising', 'falling']).optional().describe('Edge polarity used for periods (default rising).'),
      startTimePs: z.number().optional().describe('Optional window start in picoseconds.'),
      endTimePs: z.number().optional().describe('Optional window end in picoseconds.'),
      threshold: z.number().optional().describe('Optional analog crossing threshold.'),
    }),
    annotations: readOnly,
  }, args => guarded(() => service.measureFrequency(args.handle, args)))

  server.registerTool('waveform_export_wavedrom', {
    title: 'Export WaveDrom JSON specification',
    description: 'Export selected signals over a window as a WaveDrom JSON spec that can be rendered with the render tool (kind: wavedrom).',
    inputSchema: z.object({
      handle: z.string().min(1).describe('Handle returned by waveform_open.'),
      signals: z.array(z.string().min(1)).min(1).describe('Ordered signal paths to render.'),
      startTimePs: z.number().optional().describe('Window start in picoseconds.'),
      endTimePs: z.number().optional().describe('Window end in picoseconds.'),
      samples: z.number().int().min(2).optional().describe('Uniform sample count.'),
      title: z.string().optional().describe('Optional WaveDrom header title.'),
    }),
    annotations: readOnly,
  }, args => guarded(() => service.exportWaveDrom(args.handle, args)))

  return server
}

/** Options for {@link startWaveformMcpServer}. */
export interface StartWaveformMcpServerOptions {
  /** Process environment; {@link MCP_CONFIG_ENV} carries optional JSON config overrides. */
  readonly env: Readonly<Record<string, string | undefined>>
  /** JSON-RPC input stream. */
  readonly stdin: Readable
  /** JSON-RPC output stream. */
  readonly stdout: Writable
  /** Optional binary FST decoder port. */
  readonly fstAdapter?: FstAdapterPort | undefined
}

/**
 * Validate environment configuration and start the waveform MCP stdio server.
 * @param options - environment, stdio streams, and optional FST adapter.
 * @returns stdio handle whose `close()` releases opened traces and closes the transport.
 * @throws PackHardwareError `PACK_HARDWARE_CONFIG` when {@link MCP_CONFIG_ENV} is invalid JSON or violates {@link Config}.
 */
export async function startWaveformMcpServer(options: StartWaveformMcpServerOptions): Promise<StdioServerHandle> {
  const raw = options.env[MCP_CONFIG_ENV]
  let parsed: unknown = {}
  if (raw !== undefined && raw.trim() !== '') {
    try {
      parsed = JSON.parse(raw)
    } catch (error: unknown) {
      throw new PackHardwareError(`waveform MCP server: ${MCP_CONFIG_ENV} is not valid JSON`, 'PACK_HARDWARE_CONFIG', { cause: error })
    }
  }
  const checked = await Config['~standard'].validate(parsed)
  if (checked.issues !== undefined) {
    throw new PackHardwareError(`waveform MCP server: ${MCP_CONFIG_ENV} does not match pack-hardware configuration`, 'PACK_HARDWARE_CONFIG')
  }
  const settings = resolveConfig(checked.value as Config)
  const service = new WaveformServiceImpl(settings)
  if (options.fstAdapter !== undefined) service.registerFstAdapter(options.fstAdapter)
  const handle = serveStdio(() => createWaveformMcpServer(service), {
    transport: new StdioServerTransport(options.stdin, options.stdout),
  })
  return {
    close: async () => {
      service.dispose()
      await handle.close()
    },
  }
}
