/**
 * Shared, non-plugin hook protocol library: matching, command execution and
 * decoding, restrictive outcome merging, durable event helpers, and detached
 * run quiescence. Claude Code and Codex bridges own their distinct payloads,
 * environment rules, matcher mode, and typed extension-point mappings.
 * @module @moonweaveai/orsus-hook-protocol
 */

export { PORTABLE_HOOK_EVENTS } from './types.ts'
export type {
  CommandHook,
  HookDialect,
  HookOutput,
  MatcherGroup,
  MatcherMode,
  PortableHookEvent,
  PortableHookOutput,
} from './types.ts'
export { matcherDiagnostic, matchesMatcher, selectHookGroups } from './matcher.ts'
export { parseHookOutput, parsePortableHookOutput } from './codec.ts'
export {
  DEFAULT_HOOK_TIMEOUT_MS,
  DEFAULT_PORTABLE_HOOK_MAX_OUTPUT_BYTES,
  DEFAULT_PORTABLE_HOOK_TIMEOUT_MS,
  runHook,
  runPortableHook,
} from './runner.ts'
export type { PortableHookHandler, RunHookOptions, RunHookResult, RunPortableHookOptions, RunPortableHookResult } from './runner.ts'
export { mergeHookOutputs } from './merge.ts'
export type { MergedDecision, MergedHookOutcome } from './merge.ts'
export { appendHookInvoked, appendHookResult, DEFAULT_STDERR_SUMMARY_MAX_CHARS, summarizeStderr } from './events.ts'
export type { HookInvocation, HookResultRecord } from './events.ts'
export { createDetachedRuns } from './detached.ts'
export type { DetachedRuns } from './detached.ts'
