/**
 * Typed failures of the capability catalog and their localized reports.
 * @module @moonweaveai/dsh-experimental-capability-catalog/errors
 */

import { HarnessError } from '@moonweaveai/dsh-llm'
import type { LocalizedMessage, SourceFailure } from './types.ts'

/**
 * Failure codes of the catalog.
 *
 * - `CAPABILITY_NOT_FOUND`: no entry has the requested id.
 * - `CAPABILITY_SOURCE_DUPLICATE`: a source with that name is registered already.
 * - `CAPABILITY_SOURCE_UNREACHABLE`: a source's backing service or registry did not answer with a usable response.
 * - `CAPABILITY_SOURCE_TIMEOUT`: a source did not finish inside `sourceTimeoutSeconds`.
 * - `CAPABILITY_SOURCE_INVALID`: a source's document is unreadable as a whole (not JSON, wrong envelope, or too large).
 * - `CAPABILITY_SOURCE_INCOMPLETE`: a source could not enumerate everything it holds, so its last good entries stay.
 * - `CAPABILITY_SOURCE_FAILED`: a source raised a failure without a code.
 * - `CAPABILITY_CLOSED`: the catalog was disposed.
 * - `CAPABILITY_SCOPE_DENIED`: the request names a scope the agent may not install into without an owner setting.
 * - `CAPABILITY_INSTALL_UNSUPPORTED`: no installer is registered for the entry's kind.
 * - `CAPABILITY_APPROVAL_REQUIRED`: the call reached the install step without an approval recorded for it.
 * - `CAPABILITY_DIGEST_MISMATCH`: the entry's pinned content, or the installed package, differs from what was approved.
 * - `CAPABILITY_ALREADY_INSTALLED`: the capability is already present in the requested scope.
 * - `CAPABILITY_INSTALL_FAILED`: the install did not complete; the tool set is unchanged.
 */
export type CapabilityErrorCode =
  | 'CAPABILITY_NOT_FOUND'
  | 'CAPABILITY_SOURCE_DUPLICATE'
  | CapabilitySourceFailureCode
  | 'CAPABILITY_CLOSED'
  | CapabilityInstallFailureCode

/** Codes that an install request can fail with. */
export type CapabilityInstallFailureCode =
  | 'CAPABILITY_SCOPE_DENIED'
  | 'CAPABILITY_INSTALL_UNSUPPORTED'
  | 'CAPABILITY_APPROVAL_REQUIRED'
  | 'CAPABILITY_DIGEST_MISMATCH'
  | 'CAPABILITY_ALREADY_INSTALLED'
  | 'CAPABILITY_INSTALL_FAILED'

/** Codes that a source failure report can carry. */
export type CapabilitySourceFailureCode =
  | 'CAPABILITY_SOURCE_UNREACHABLE'
  | 'CAPABILITY_SOURCE_TIMEOUT'
  | 'CAPABILITY_SOURCE_INVALID'
  | 'CAPABILITY_SOURCE_INCOMPLETE'
  | 'CAPABILITY_SOURCE_FAILED'

/** Structured failure raised by `ctx.capabilities`. Messages carry ids and counts, never Host paths or credential values. */
export class CapabilityError extends HarnessError {
  declare readonly code: CapabilityErrorCode
  /** The same report in both languages; `message` repeats its English text. Present on install failures. */
  readonly localized: LocalizedMessage | undefined

  /**
   * @param message - actionable description without Host paths or credential values.
   * @param code - stable failure code.
   * @param options - causal error.
   * @param localized - the report in both languages, when the failure reaches a person.
   */
  constructor(message: string, code: CapabilityErrorCode, options?: ErrorOptions, localized?: LocalizedMessage) {
    super(message, code, options)
    this.name = 'CapabilityError'
    this.localized = localized
  }
}

/**
 * Build an install failure whose message is the English text of its localized report.
 * @param code - failure code of the request.
 * @param message - the report in both languages.
 * @param cause - the causal failure; it stays in the Host log and never reaches the model.
 * @returns the typed error.
 */
export function installFailure(code: CapabilityErrorCode, message: LocalizedMessage, cause?: unknown): CapabilityError {
  return new CapabilityError(message.en, code, cause === undefined ? undefined : { cause }, message)
}

const SOURCE_FAILURE_CODES: ReadonlySet<string> = new Set<CapabilitySourceFailureCode>([
  'CAPABILITY_SOURCE_UNREACHABLE',
  'CAPABILITY_SOURCE_TIMEOUT',
  'CAPABILITY_SOURCE_INVALID',
  'CAPABILITY_SOURCE_INCOMPLETE',
  'CAPABILITY_SOURCE_FAILED',
])

function isSourceFailureCode(code: string): code is CapabilitySourceFailureCode {
  return SOURCE_FAILURE_CODES.has(code)
}

/**
 * Describe a source failure in English and Chinese. Each text names the source, what stays usable, and the next step.
 * @param code - failure code of the source.
 * @param source - name of the failing source.
 * @returns the message in both languages.
 */
export function describeSourceFailure(code: CapabilitySourceFailureCode, source: string): LocalizedMessage {
  switch (code) {
    case 'CAPABILITY_SOURCE_UNREACHABLE':
      return {
        en: `Capability source "${source}" did not answer; its last good entries stay in use. Check its service or network and refresh again.`,
        zh: `能力来源“${source}”没有响应，继续使用其上一次成功的条目。请检查该来源的服务或网络后再刷新。`,
      }
    case 'CAPABILITY_SOURCE_TIMEOUT':
      return {
        en: `Capability source "${source}" did not finish in time; its last good entries stay in use. Refresh again or raise sourceTimeoutSeconds.`,
        zh: `能力来源“${source}”未在限时内完成，继续使用其上一次成功的条目。请再次刷新，或调大 sourceTimeoutSeconds。`,
      }
    case 'CAPABILITY_SOURCE_INVALID':
      return {
        en: `Capability source "${source}" returned a document that cannot be read; its last good entries stay in use. Check the source's address and format.`,
        zh: `能力来源“${source}”返回了无法读取的文档，继续使用其上一次成功的条目。请检查该来源的地址与格式。`,
      }
    case 'CAPABILITY_SOURCE_INCOMPLETE':
      return {
        en: `Capability source "${source}" could not list everything it holds; its last good entries stay in use. Refresh again later.`,
        zh: `能力来源“${source}”无法列出其全部内容，继续使用其上一次成功的条目。请稍后再刷新。`,
      }
    case 'CAPABILITY_SOURCE_FAILED':
      return {
        en: `Capability source "${source}" failed unexpectedly; its last good entries stay in use. See the host log and refresh again.`,
        zh: `能力来源“${source}”意外失败，继续使用其上一次成功的条目。请查看主机日志后再刷新。`,
      }
    default:
      return assertNever(code)
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled capability source failure code: ${String(value)}`)
}

/**
 * Turn whatever a source raised into the failure report of its source.
 * @param source - name of the failing source.
 * @param error - the raised value.
 * @returns a report whose code is the error's own source failure code, or `CAPABILITY_SOURCE_FAILED`.
 */
export function failureOf(source: string, error: unknown): SourceFailure {
  const code = error instanceof CapabilityError && isSourceFailureCode(error.code) ? error.code : 'CAPABILITY_SOURCE_FAILED'
  return { code, message: describeSourceFailure(code, source) }
}
