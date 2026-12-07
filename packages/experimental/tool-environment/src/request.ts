/**
 * Model-visible request vocabulary of the `environment` tool: the actions, their action classes, the explicit
 * `resolveRequest` step that turns raw arguments into one tagged request, and the change diff shown for approval.
 * @module @moonweaveai/orsus-experimental-tool-environment/request
 */

import { isDigestPinnedImageRef, type EnvironmentRecord } from '@moonweaveai/orsus-experimental-environment'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { EnvironmentToolError } from './errors.ts'

/** Every value of the tool's `action` parameter. */
export const ENVIRONMENT_ACTIONS = ['status', 'snapshot', 'restore', 'request_change', 'forward_port'] as const

/** Value of the tool's `action` parameter. */
export type EnvironmentAction = (typeof ENVIRONMENT_ACTIONS)[number]

/** Every execution target kind exposed by `status` and `switch_target`. */
export const ENVIRONMENT_TARGET_KINDS = ['host', 'container', 'ssh'] as const

/** Unified execution target kind (`'host' | 'container' | 'ssh'`). */
export type EnvironmentTargetKind = (typeof ENVIRONMENT_TARGET_KINDS)[number]

/** Every value of the `change` parameter of `request_change`. */
export const ENVIRONMENT_CHANGE_KINDS = ['widen_network', 'add_gpu', 'change_image', 'switch_target'] as const

/** Kind of environment change a model can request. */
export type EnvironmentChangeKind = (typeof ENVIRONMENT_CHANGE_KINDS)[number]

/** Every value of the `takeover` parameter of `request_change`. */
export const ENVIRONMENT_TAKEOVER_SURFACES = ['browser'] as const

/** Surface of the environment a model can ask a human to take over. */
export type EnvironmentTakeoverSurface = (typeof ENVIRONMENT_TAKEOVER_SURFACES)[number]

/** Action class of a call: `routine` runs under the Session's ordinary permissions, `environment-widen` always asks. */
export type EnvironmentActionClass = 'routine' | 'environment-widen'

/** Action class of each action, as fixed by the Stage 2 identifier table. */
export const ENVIRONMENT_ACTION_CLASSES: Readonly<Record<EnvironmentAction, EnvironmentActionClass>> = {
  status: 'routine',
  snapshot: 'routine',
  restore: 'environment-widen',
  request_change: 'environment-widen',
  forward_port: 'routine',
}

/** Raw arguments the model supplies; every field except `action` is optional until {@link resolveRequest}. */
export interface EnvironmentToolArguments {
  readonly action: EnvironmentAction
  readonly label?: string | undefined
  readonly snapshotId?: string | undefined
  readonly change?: EnvironmentChangeKind | undefined
  readonly takeover?: EnvironmentTakeoverSurface | undefined
  readonly domains?: readonly string[] | undefined
  readonly gpus?: number | undefined
  readonly image?: string | undefined
  readonly target?: EnvironmentTargetKind | undefined
  readonly sshProfile?: string | undefined
  readonly reason?: string | undefined
  readonly port?: number | undefined
  readonly close?: boolean | undefined
}

/** A validated change request. */
export type EnvironmentChange =
  | { readonly kind: 'widen_network'; readonly domains: readonly string[]; readonly reason: string }
  | { readonly kind: 'add_gpu'; readonly gpus: number; readonly reason: string }
  | { readonly kind: 'change_image'; readonly image: string; readonly reason: string }
  | {
    readonly kind: 'switch_target'
    readonly target: EnvironmentTargetKind
    readonly sshProfile?: string | undefined
    readonly reason: string
  }
  | { readonly kind: 'takeover'; readonly surface: EnvironmentTakeoverSurface; readonly reason: string }

/** One validated call of the tool. */
export type EnvironmentToolRequest =
  | { readonly action: 'status' }
  | { readonly action: 'snapshot'; readonly label: string | undefined }
  | { readonly action: 'restore'; readonly snapshotId: string }
  | { readonly action: 'request_change'; readonly change: EnvironmentChange }
  | { readonly action: 'forward_port'; readonly port: number; readonly close: boolean }

const SSH_IMAGE_PREFIX = 'ssh/'
const SSH_IMAGE_SUFFIX = `@sha256:${'0'.repeat(64)}`

/**
 * Derive the unified execution target kind from an environment record's provider and isolation level.
 * @param provider - provider kind identifier (`'host'`, `'ssh'`, `'docker'`, `'apple-container'`, etc.).
 * @param isolation - isolation boundary reported by the provider.
 * @returns `'host'`, `'ssh'`, or `'container'`.
 */
export function targetKindOf(provider: string, isolation: string): EnvironmentTargetKind {
  if (provider === 'host' || isolation === 'same-world') return 'host'
  if (provider === 'ssh' || isolation === 'remote') return 'ssh'
  return 'container'
}

/**
 * Extract the SSH alias from an SSH environment image reference (`ssh/<alias>@sha256:0…0`).
 * @param image - digest-pinned image reference.
 * @returns the SSH alias, or `undefined` when `image` is not an SSH alias image.
 */
export function sshAliasOfEnvironmentImage(image: string): string | undefined {
  if (!image.startsWith(SSH_IMAGE_PREFIX) || !image.endsWith(SSH_IMAGE_SUFFIX)) return undefined
  const alias = image.slice(SSH_IMAGE_PREFIX.length, -SSH_IMAGE_SUFFIX.length)
  return alias.length > 0 ? alias : undefined
}

function requiredText(value: string | undefined, name: string, action: string): string {
  const trimmed = value?.trim() ?? ''
  if (trimmed === '') throw new EnvironmentToolError(`${action} needs a non-empty ${name}.`)
  return trimmed
}

function resolveChange(args: EnvironmentToolArguments): EnvironmentChange {
  const reason = requiredText(args.reason, 'reason', 'request_change')
  if (args.takeover !== undefined) {
    if (args.change !== undefined) throw new EnvironmentToolError('request_change takes either change or takeover, not both.')
    return { kind: 'takeover', surface: args.takeover, reason }
  }
  switch (args.change) {
    case undefined:
      throw new EnvironmentToolError(`request_change needs change: one of ${ENVIRONMENT_CHANGE_KINDS.join(', ')}, or takeover: browser.`)
    case 'widen_network': {
      const domains = [...new Set((args.domains ?? []).map(domain => domain.trim().toLowerCase().replace(/\.+$/u, '')))]
      if (domains.length === 0 || domains.some(domain => domain === '' || /\s/u.test(domain))) {
        throw new EnvironmentToolError('widen_network needs domains: a non-empty list of host names or wildcard patterns without spaces.')
      }
      return { kind: 'widen_network', domains, reason }
    }
    case 'add_gpu': {
      const { gpus } = args
      if (gpus === undefined || !Number.isInteger(gpus) || gpus < 1) {
        throw new EnvironmentToolError('add_gpu needs gpus: the total GPU count wanted, an integer of at least 1.')
      }
      return { kind: 'add_gpu', gpus, reason }
    }
    case 'change_image': {
      const image = requiredText(args.image, 'image', 'change_image')
      if (!isDigestPinnedImageRef(image)) {
        throw new EnvironmentToolError('change_image needs a digest-pinned image such as name@sha256:<64 hex digits>.')
      }
      return { kind: 'change_image', image, reason }
    }
    case 'switch_target': {
      const target = args.target
      if (target === undefined || !ENVIRONMENT_TARGET_KINDS.includes(target)) {
        throw new EnvironmentToolError(`switch_target needs target: one of ${ENVIRONMENT_TARGET_KINDS.join(', ')}.`)
      }
      if (target === 'ssh') {
        const sshProfile = requiredText(args.sshProfile, 'sshProfile', 'switch_target (ssh)')
        if (/\s/u.test(sshProfile)) {
          throw new EnvironmentToolError('switch_target sshProfile must not contain whitespace.')
        }
        return { kind: 'switch_target', target, sshProfile, reason }
      }
      return { kind: 'switch_target', target, reason }
    }
    /* v8 ignore next -- closed EnvironmentChangeKind union; the tool schema validates the enum first. */
    default:
      return assertNever(args.change, 'EnvironmentChangeKind')
  }
}

/**
 * Turn raw arguments into one validated request. This is the only place the tool defaults or validates fields, so
 * the approval gate and the executor agree on what a call asks for.
 * @param args - arguments as the model supplied them.
 * @returns the tagged request.
 * @throws EnvironmentToolError with a model-readable message when a field the action needs is missing or malformed.
 */
export function resolveRequest(args: EnvironmentToolArguments): EnvironmentToolRequest {
  switch (args.action) {
    case 'status':
      return { action: 'status' }
    case 'snapshot': {
      const label = args.label?.trim()
      return { action: 'snapshot', label: label === '' ? undefined : label }
    }
    case 'restore':
      return { action: 'restore', snapshotId: requiredText(args.snapshotId, 'snapshotId', 'restore') }
    case 'request_change':
      return { action: 'request_change', change: resolveChange(args) }
    case 'forward_port': {
      const { port } = args
      if (port === undefined || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new EnvironmentToolError('forward_port needs port: an integer from 1 to 65535.')
      }
      return { action: 'forward_port', port, close: args.close === true }
    }
    /* v8 ignore next -- closed EnvironmentAction union; the tool schema validates the enum first. */
    default:
      return assertNever(args.action, 'EnvironmentAction')
  }
}

/**
 * Whether a change takes effect without restarting the environment.
 * @param change - validated change.
 * @returns true for network widening and takeover, which act when approved.
 */
export function appliesImmediately(change: EnvironmentChange): boolean {
  return change.kind === 'widen_network' || change.kind === 'takeover'
}

/**
 * Render the change a call would make as a diff for the approval prompt.
 * @param record - environment record the change applies to, or `undefined` when unbound for `switch_target`.
 * @param change - validated change.
 * @param network - effective allow count and posture, from the egress policy when one is stored.
 * @returns the multi-line text; it names ids, domains, counts, targets, and image references only.
 */
export function describeChange(
  record: EnvironmentRecord | undefined,
  change: EnvironmentChange,
  network: { readonly allow: number; readonly posture: string },
): string {
  const header = record === undefined
    ? 'Environment unbound (host world)'
    : `Environment ${record.id} (provider ${record.provider}, revision ${record.revision})`
  const body = ((): string[] => {
    switch (change.kind) {
      case 'widen_network':
        return [`network.allow (${network.allow} allowed now, posture ${network.posture})`, ...change.domains.map(domain => `+ ${domain}`)]
      case 'add_gpu':
        return ['resources.gpus', `- ${record?.resources.gpus ?? 0}`, `+ ${change.gpus}`]
      case 'change_image':
        return ['image', `- ${record?.image ?? 'none'}`, `+ ${change.image}`]
      case 'switch_target': {
        const currentKind = record === undefined ? 'host' : targetKindOf(record.provider, record.isolation)
        const currentAlias = record === undefined ? undefined : sshAliasOfEnvironmentImage(record.image)
        const fromLabel = currentKind === 'ssh' && currentAlias !== undefined ? `ssh (${currentAlias})` : currentKind
        const toLabel = change.target === 'ssh' && change.sshProfile !== undefined
          ? `ssh (${change.sshProfile})`
          : change.target
        return ['execution.target', `- ${fromLabel}`, `+ ${toLabel}`]
      }
      case 'takeover':
        return [`takeover (${change.surface})`, `+ you control the ${change.surface} until you return control`]
      /* v8 ignore next -- closed EnvironmentChange union. */
      default:
        return assertNever(change, 'EnvironmentChange')
    }
  })()
  const effect = change.kind === 'takeover'
    ? 'Takes effect when you approve: open the Environment tab to sign in. The Agent waits until you return control.'
    : change.kind === 'switch_target'
      ? 'Takes effect when approved (or when your next turn starts while running): execution switches to the selected target.'
      : appliesImmediately(change)
        ? 'Takes effect at the next network request.'
        : 'Takes effect when your next turn starts: the environment restarts and its running processes end.'
  return [header, `Reason: ${change.reason}`, ...body, effect].join('\n')
}

/** A request whose action class is `environment-widen`. */
export type WideningRequest = Extract<EnvironmentToolRequest, { readonly action: 'restore' | 'request_change' }>

/**
 * Whether a request needs approval before it runs.
 * @param request - validated request.
 * @returns true for `environment-widen` actions.
 */
export function isWidening(request: EnvironmentToolRequest): request is WideningRequest {
  return ENVIRONMENT_ACTION_CLASSES[request.action] === 'environment-widen'
}
