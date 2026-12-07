/**
 * Action-class safety classifier for the systems pack: classifies `apply`, `deploy`, and `push` tool and shell
 * invocations (`terraform apply`, `tofu apply`, `kubectl apply`, `helm upgrade`/`install`, `git push`, container
 * image pushes, etc.) into the sensitive Stage 2 action classes (`deploy` and `publish`) defined in
 * `@moonweaveai/cantilune-experimental-autonomy`.
 * @module @moonweaveai/cantilune-experimental-pack-systems/safety/classifier
 */

import type { ActionClassification, ClassifierCall } from '@moonweaveai/cantilune-experimental-autonomy'
import type { ResolvedConfig } from '../config.ts'

/** Registered name of the IaC plan review model tool. */
export const IAC_REVIEW_TOOL = 'systems_review_iac_plan'

/** Registered name of the OTel trace incident analysis model tool. */
export const TRACE_ANALYZE_TOOL = 'systems_analyze_traces'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractCommandText(input: unknown): string | undefined {
  if (!isRecord(input)) return undefined
  const direct = input['command'] ?? input['cmd'] ?? input['script']
  if (typeof direct === 'string' && direct.trim() !== '') return direct
  const argv = input['argv'] ?? input['args']
  if (Array.isArray(argv) && argv.every(item => typeof item === 'string')) {
    const joined = argv.join(' ').trim()
    return joined === '' ? undefined : joined
  }
  return undefined
}

function requestsEvidenceWrite(input: unknown): boolean {
  return isRecord(input) && input['recordEvidence'] === true
}

/**
 * Classify a tool call for `ctx.autonomy`:
 * - `systems_review_iac_plan` and `systems_analyze_traces` are `read` (or `write-domain` when `recordEvidence` is true).
 * - Dedicated deploy tools and shell commands matching `deployCommandPatterns` (such as `terraform apply`, `tofu apply`,
 *   `kubectl apply`, `helm upgrade`, `helm install`) are classified as sensitive `deploy`.
 * - Dedicated publish tools and shell commands matching `publishCommandPatterns` (such as `git push`, `docker push`,
 *   `helm push`) are classified as sensitive `publish`.
 * - All other calls return `undefined` to defer to the next autonomy classifier.
 *
 * @param call - tool name and parsed model arguments from `ctx.autonomy`.
 * @param config - resolved systems-pack configuration holding tool lists and compiled command patterns.
 * @returns an autonomy classification, or `undefined` to defer.
 */
export function classifySystemsCall(
  call: Pick<ClassifierCall, 'toolName' | 'input'>,
  config: ResolvedConfig,
): ActionClassification | undefined {
  if (call.toolName === IAC_REVIEW_TOOL || call.toolName === TRACE_ANALYZE_TOOL) {
    return { kind: 'class', actionClass: requestsEvidenceWrite(call.input) ? 'write-domain' : 'read' }
  }
  if (config.deployToolSet.has(call.toolName)) {
    return { kind: 'class', actionClass: 'deploy' }
  }
  if (config.publishToolSet.has(call.toolName)) {
    return { kind: 'class', actionClass: 'publish' }
  }
  if (!config.shellToolSet.has(call.toolName)) return undefined

  const command = extractCommandText(call.input)
  if (command === undefined) return undefined

  if (config.deployCommands.some(pattern => pattern.test(command))) {
    return { kind: 'class', actionClass: 'deploy' }
  }
  if (config.publishCommands.some(pattern => pattern.test(command))) {
    return { kind: 'class', actionClass: 'publish' }
  }
  return undefined
}
