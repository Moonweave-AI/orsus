/**
 * Action-class safety classifier for hardware tool calls: classifies virtual simulation, synthesis,
 * and EDA checks (QEMU, Renode, Verilator, Icarus, Yosys, ngspice, Xyce, KiCad CLI) as routine
 * (`write-domain` or `read`), while classifying physical flashing over USB, serial, or JTAG
 * (`openocd`, `esptool`, `dfu-util`, `stm32flash`, `west flash`, `pio run -t upload`, `hardware_flash`)
 * as `hardware-flash` requiring per-Session human approval through `ctx.autonomy`.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/safety
 */

import type { ActionClassification, ClassifierCall } from '@moonweaveai/cantilune-experimental-autonomy'
import type { ResolvedConfig } from './config.ts'

/** High-level hardware execution target classification. */
export type HardwareTargetClass = 'hardware-flash' | 'virtual-routine' | 'analysis-read' | 'unclassified'

/** Detailed classification result for a hardware tool call. */
export interface HardwareSafetyDecision {
  /** Hardware safety category. */
  readonly targetClass: HardwareTargetClass
  /** Autonomy classification returned to `ctx.autonomy`, or `undefined` to defer to other classifiers. */
  readonly classification: ActionClassification | undefined
  /** Matched command or tool reason for diagnostics. */
  readonly reason?: string | undefined
}

const READ_ONLY_HARDWARE_TOOL = /^(?:mcp__[^_]+__)?(?:waveform_|kicad_parse|kicad_validate|datasheet_extract)/u

function extractCommandText(input: unknown, keys: readonly string[]): string | undefined {
  if (typeof input === 'string') return input
  if (typeof input !== 'object' || input === null) return undefined
  const record = input as Readonly<Record<string, unknown>>
  const parts: string[] = []
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') parts.push(value)
  }
  return parts.length > 0 ? parts.join('\n') : undefined
}

/**
 * Evaluate whether a tool call targets physical hardware flashing, a routine virtual simulator/EDA
 * tool, a read-only hardware analyzer, or falls outside hardware classification.
 * Physical flash patterns always take precedence over virtual patterns in chained shell commands.
 * @param call - tool name and model arguments.
 * @param settings - validated pack configuration with compiled safety regular expressions.
 * @returns structured decision including the autonomy {@link ActionClassification}.
 */
export function evaluateHardwareCallSafety(
  call: Pick<ClassifierCall, 'toolName' | 'input'>,
  settings: ResolvedConfig,
): HardwareSafetyDecision {
  const toolName = call.toolName.trim()
  const lowerTool = toolName.toLowerCase()

  if (settings.flashTools.some(pattern => pattern.test(toolName))) {
    return {
      targetClass: 'hardware-flash',
      classification: { kind: 'class', actionClass: 'hardware-flash' },
      reason: `tool "${toolName}" performs physical hardware flashing`,
    }
  }

  if (READ_ONLY_HARDWARE_TOOL.test(toolName)) {
    return {
      targetClass: 'analysis-read',
      classification: { kind: 'class', actionClass: 'read' },
      reason: `tool "${toolName}" is a read-only hardware analyzer`,
    }
  }

  if (settings.shellTools.has(lowerTool)) {
    const command = extractCommandText(call.input, settings.commandArguments)
    if (command !== undefined) {
      // Physical flashing always wins even when chained after a virtual build or simulation step.
      const matchedFlash = settings.flashCommands.find(pattern => pattern.test(command))
      if (matchedFlash !== undefined) {
        return {
          targetClass: 'hardware-flash',
          classification: { kind: 'class', actionClass: 'hardware-flash' },
          reason: `shell command invokes a physical flash utility matching ${matchedFlash.source}`,
        }
      }
      const matchedVirtual = settings.virtualCommands.find(pattern => pattern.test(command))
      if (matchedVirtual !== undefined) {
        return {
          targetClass: 'virtual-routine',
          classification: { kind: 'class', actionClass: 'write-domain' },
          reason: `shell command targets virtual simulation or EDA tool matching ${matchedVirtual.source}`,
        }
      }
    }
  }

  return { targetClass: 'unclassified', classification: undefined }
}

/**
 * Autonomy classifier callback registered on `ctx.autonomy.registerClassifier()`.
 * @param call - tool call inspected by the autonomy gate.
 * @param settings - validated pack configuration.
 * @returns `ActionClassification` when the call is recognized as hardware work, or `undefined` to fall through.
 */
export function classifyHardwareCall(
  call: Pick<ClassifierCall, 'toolName' | 'input'>,
  settings: ResolvedConfig,
): ActionClassification | undefined {
  return evaluateHardwareCallSafety(call, settings).classification
}
