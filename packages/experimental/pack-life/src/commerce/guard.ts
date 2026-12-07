/**
 * The commerce guard: refuses a click on a control that completes a purchase or a binding confirmation, and keeps an
 * agent on the cart side of merchants that buy with one click on a stored method. It runs in the tool pipeline, so the
 * refusal does not depend on the model's instructions.
 * @module @moonweaveai/cantilune-experimental-pack-life/commerce/guard
 */

import type { Agent } from '@moonweaveai/cantilune-agent'
import type { PreToolDecision, ToolExecution } from '@moonweaveai/cantilune-tools'
import type { ResolvedConfig } from '../config.ts'
import { PackLifeError } from '../errors.ts'
import { classifyControl, PURCHASE_CONFIRM_CLASSES, strongerControl, type ControlClass, type ControlFacts } from './controls.ts'

/** What a probe is asked about one click. */
export interface ControlProbeCall {
  /** Agent whose click is about to run. */
  readonly agent: Agent
  /** Registered name of the click tool. */
  readonly toolName: string
  /** Parsed model arguments of the call. */
  readonly arguments: unknown
  /** Aborts when the call is cancelled. */
  readonly signal: AbortSignal
}

/**
 * Reads the control a click would act on from the live page, so the decision does not rest on the model's own
 * description of the control.
 * @param call - the pending click.
 * @returns the control's facts, or `undefined` when the probe cannot tell which control the call targets.
 */
export type ControlProbe = (call: ControlProbeCall) => ControlFacts | undefined | Promise<ControlFacts | undefined>

/** Public service interface provided at `ctx.commerceGuard`. */
export interface CommerceGuardService {
  /**
   * Add a probe that reads the clicked control from the live page.
   * @param probe - the probe; a probe that throws makes the click fail closed.
   * @returns a disposer that removes it.
   */
  registerProbe(probe: ControlProbe): () => void
  /**
   * Classify a call from its arguments alone, as the autonomy classifier does.
   * @param toolName - registered tool name.
   * @param input - parsed model arguments.
   * @returns the class of the clicked control, or `undefined` when the tool is not a click tool.
   */
  classifyCall(toolName: string, input: unknown): ControlClass | undefined
  /**
   * Mark a merchant as buying with one click on a stored method; the agent then stays on the cart side of it.
   * @param agent - the agent that found it.
   * @param host - merchant host name.
   */
  flagMerchant(agent: Agent, host: string): void
  /**
   * Whether a merchant is flagged for an agent, by the configuration or by an earlier call.
   * @param agent - the agent.
   * @param host - merchant host name.
   * @returns true when only the cart side of the merchant is allowed.
   */
  isFlagged(agent: Agent, host: string): boolean
  /**
   * The tool pipeline decision for one call; registered on `tools/pre-execute` by the plugin.
   * @param exec - the pending call.
   * @returns a denial for a refused click, otherwise `undefined`.
   */
  decide(exec: ToolExecution): Promise<PreToolDecision | undefined>
}

const PURCHASE_CONFIRM_TEXT = 'Not allowed (purchase-confirm): this click would complete a purchase or a binding confirmation, which only the owner does. '
  + 'Stop at the cart, then call commerce_checkout so the owner can complete it in the live browser view.'
const STOP_AT_CART_TEXT = 'Not allowed: this merchant buys with one click on a stored method, so you work on it only up to the cart. '
  + 'Call commerce_checkout now and stop.'

function normalizeHost(host: string): string {
  const trimmed = host.trim()
  return URL.canParse(`http://${trimmed}`) ? new URL(`http://${trimmed}`).hostname.toLowerCase() : trimmed.toLowerCase()
}

function hostOf(url: string | undefined): string | undefined {
  if (url === undefined || !URL.canParse(url)) return undefined
  const hostname = new URL(url).hostname.toLowerCase()
  return hostname === '' ? undefined : hostname
}

function hostsOf(facts: ControlFacts): string[] {
  return [facts.pageUrl, facts.formAction].flatMap((url) => {
    const host = hostOf(url)
    return host === undefined ? [] : [host]
  })
}

/** Default implementation of {@link CommerceGuardService}. */
export class CommerceGuard implements CommerceGuardService {
  private readonly probes = new Set<ControlProbe>()
  private readonly flagged = new WeakMap<Agent, Set<string>>()

  /**
   * @param config - validated configuration.
   * @param warn - reports a probe failure.
   */
  constructor(private readonly config: ResolvedConfig, private readonly warn: (message: string, error: unknown) => void) {}

  registerProbe(probe: ControlProbe): () => void {
    this.probes.add(probe)
    return () => { this.probes.delete(probe) }
  }

  flagMerchant(agent: Agent, host: string): void {
    const hosts = this.flagged.get(agent) ?? new Set<string>()
    hosts.add(normalizeHost(host))
    this.flagged.set(agent, hosts)
  }

  isFlagged(agent: Agent, host: string): boolean {
    const name = normalizeHost(host)
    return this.flagged.get(agent)?.has(name) === true || this.config.oneClickHosts.some(pattern => pattern.test(name))
  }

  classifyCall(toolName: string, input: unknown): ControlClass | undefined {
    return this.isClickTool(toolName) ? this.classifyAll(this.factsOf(input)) : undefined
  }

  async decide(exec: ToolExecution): Promise<PreToolDecision | undefined> {
    const agent = exec.agent
    if (agent === undefined || !this.isClickTool(exec.name)) return undefined
    const facts = this.factsOf(exec.arguments)
    let verdict = this.classifyAll(facts)
    const hostFacts: ControlFacts[] = [...facts]
    for (const probe of this.probes) {
      let seen: ControlFacts | undefined
      try {
        seen = await probe({ agent, toolName: exec.name, arguments: exec.arguments, signal: exec.signal })
      } catch (error: unknown) {
        this.warn(`A commerce control probe failed for ${exec.name}; the click is refused.`, error)
        return this.deny('The page control could not be checked, so the click is refused. Try again or call commerce_checkout.', 'COMMERCE_PROBE_FAILED')
      }
      if (seen === undefined) continue
      hostFacts.push(seen)
      verdict = strongerControl(verdict, this.classify(seen))
    }
    if (PURCHASE_CONFIRM_CLASSES.has(verdict)) return this.deny(PURCHASE_CONFIRM_TEXT, 'COMMERCE_PURCHASE_CONFIRM')
    const flagged = hostFacts.some(item => hostsOf(item).some(host => this.isFlagged(agent, host)))
    if (verdict === 'checkout-proceed' && flagged) return this.deny(STOP_AT_CART_TEXT, 'COMMERCE_STOP_AT_CART')
    return undefined
  }

  private deny(reason: string, code: PackLifeError['code']): PreToolDecision {
    return { kind: 'deny', reason, info: { name: 'PackLifeError', code } }
  }

  private classify(facts: ControlFacts): ControlClass {
    return classifyControl(facts, { extraFinal: this.config.extraFinal })
  }

  private classifyAll(factsList: readonly ControlFacts[]): ControlClass {
    return factsList.reduce<ControlClass>((best, facts) => strongerControl(best, this.classify(facts)), 'other')
  }

  private isClickTool(toolName: string): boolean {
    return this.config.clickTools.some(pattern => pattern.test(toolName))
  }

  /** Read individual and combined control descriptions and page URLs from the configured argument names. */
  private factsOf(input: unknown): ControlFacts[] {
    const fields: Readonly<Record<string, unknown>> = typeof input === 'object' && input !== null ? Object.fromEntries(Object.entries(input)) : {}
    const parts = this.config.controlArguments.flatMap((name) => {
      const value = fields[name]
      return typeof value === 'string' && value.trim() !== '' ? [value] : []
    })
    const labels = parts.length <= 1 ? [parts[0] ?? ''] : [parts.join(' '), ...parts]
    const urls = [...new Set(['url', 'pageUrl'].flatMap((name) => {
      const value = fields[name]
      return typeof value === 'string' && value !== '' ? [value] : []
    }))]
    return urls.length === 0 ? labels.map(label => ({ label })) : urls.flatMap(pageUrl => labels.map(label => ({ label, pageUrl })))
  }
}
