/**
 * In-process read-only solver and complexity analysis tools backed by {@link AlgorithmsPackService}.
 * @module @moonweaveai/cantilune-experimental-pack-algorithms/tools
 */

import { defineTool, type ToolDefinition } from '@moonweaveai/cantilune-tools'
import type { AlgorithmsPackService } from './index.ts'

/** Registered tool name for parsing SAT, SMT, and MIP solver outputs. */
export const ALGORITHMS_PARSE_SOLVER_TOOL = 'algorithms_parse_solver'

/** Registered tool name for empirical complexity fitting and Vega-Lite/SVG plot generation. */
export const ALGORITHMS_COMPLEXITY_PLOT_TOOL = 'algorithms_complexity_plot'

/** All read-only model tool names registered by the algorithms pack. */
export const ALGORITHMS_TOOL_NAMES = [ALGORITHMS_PARSE_SOLVER_TOOL, ALGORITHMS_COMPLEXITY_PLOT_TOOL] as const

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
 * Create the attested read-only model tools backed by `ctx.algorithmsPack`.
 * @param service - mounted algorithms pack service.
 * @returns tool definitions ready for `ctx.tools.register()`.
 */
export function createAlgorithmsTools(service: AlgorithmsPackService): readonly ToolDefinition[] {
  const parseSolverTool = defineTool({
    name: ALGORITHMS_PARSE_SOLVER_TOOL,
    description: 'Parse Kissat/CaDiCaL SAT, Z3 SMT-LIB2, or HiGHS/SCIP/OR-Tools MIP solver output into structured status and assignments.',
    parameters: {
      kind: { type: 'string', required: true, enum: ['sat', 'smt', 'mip'], description: 'Solver output family.' },
      output: { type: 'string', required: true, description: 'Raw solver stdout text.' },
    },
    output: JSON_OUTPUT,
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const result = args.kind === 'sat'
        ? service.parseSatOutput(args.output)
        : args.kind === 'smt'
          ? service.parseSmtOutput(args.output)
          : service.parseMipOutput(args.output)
      return Promise.resolve({ json: JSON.stringify(result) })
    },
  })

  const complexityPlotTool = defineTool({
    name: ALGORITHMS_COMPLEXITY_PLOT_TOOL,
    description: 'Fit log-log asymptotic complexity slopes for empirical scaling measurements and emit a Vega-Lite specification.',
    parameters: {
      title: { type: 'string', required: true, description: 'Chart title.' },
      metric: {
        type: 'string',
        required: true,
        enum: ['instructions', 'peakRssBytes', 'wallClockMs'],
        description: 'Vertical-axis metric.',
      },
      series: {
        type: 'array',
        required: true,
        description: 'Empirical series to compare (each with label and at least two positive (n, value) points).',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            label: { type: 'string', required: true },
            points: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  n: { type: 'number', required: true },
                  value: { type: 'number', required: true },
                },
              },
            },
          },
        },
      },
      scale: { type: 'string', enum: ['log', 'linear'], description: 'Axis scale (default log).' },
    },
    output: JSON_OUTPUT,
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const spec = service.buildComplexityPlotSpec({
        title: args.title,
        metric: args.metric,
        series: args.series,
        ...(args.scale === undefined ? {} : { scale: args.scale }),
      })
      return Promise.resolve({
        json: JSON.stringify({
          fits: spec.fits,
          vegaLiteSpec: spec.vegaLiteSpec,
          svgLength: spec.svg.length,
        }),
      })
    },
  })

  return [parseSolverTool, complexityPlotTool]
}
