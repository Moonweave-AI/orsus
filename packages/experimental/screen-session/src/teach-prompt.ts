/**
 * Full-screen system prompt section guiding model-driven `teach` vs `do` first-step
 * classification, non-acting `cua.annotate` teaching turns, and `"Do it, and …"` handoffs.
 * @module @moonweaveai/orsus-experimental-screen-session/teach-prompt
 */

import type { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {} from '@moonweaveai/orsus-system-prompt'
import { ScreenSessionError } from './errors.ts'
import {
  SCREEN_REQUEST_MODES,
  type ScreenFirstStepClassification,
  type ScreenRequestMode,
} from './types.ts'

/** System-prompt section name for full-screen `teach` vs `do` guidance. */
export const SCREEN_TEACH_OR_DO_SECTION_NAME = 'screen-session:teach-or-do'

/**
 * Full-screen guidance instructing the model to classify each request as `teach` or `do`
 * directly from conversational intent (never via hardcoded keyword rules) and to use
 * `cua.annotate` without OS input during `teach` turns.
 */
export const SCREEN_TEACH_OR_DO_GUIDANCE = `Full-screen mode on this computer supports two modes: \`teach\` and \`do\`.
- On the first step of every full-screen request, classify the person's intent directly from context as either \`teach\` (asking how or where to do something) or \`do\` (asking you to carry out the task) — never rely on fixed keyword patterns.
- In \`teach\` mode: capture one display \`screenshot\`, call \`cua\` \`annotate\` with 1-based numbered \`marks\` (\`n\`, \`x\`, \`y\`, \`w\`, \`h\`, \`label\`) highlighting the real controls on screen, dispatch NO OS input actions (\`click\`, \`typeText\`, \`pressKey\`, \`drag\`, \`scroll\`, \`setValue\`), and reply in one or two concise lines referencing the circled numbers (for example ①, ②).
- In \`do\` mode (including a follow-up such as "Do it, and …" after a \`teach\` turn): operate the display directly with \`cua\`, reuse the prior \`teach\` turn's annotated target coordinates as initial targets when still valid, and declare \`intent\` ("send", "submit", "delete", "publish", "pay", or "none") whenever an action commits something.`

function isScreenRequestMode(value: unknown): value is ScreenRequestMode {
  return typeof value === 'string' && (SCREEN_REQUEST_MODES as readonly string[]).includes(value)
}

/**
 * Validate a model-produced structured first-step classification (`{ mode: 'teach' | 'do', summary? }`).
 * @param value - parsed JSON or structured output emitted by the model.
 * @returns validated immutable {@link ScreenFirstStepClassification}.
 * @throws {ScreenSessionError} `SCREEN_SESSION_INPUT_INVALID` when `value` is malformed or `mode` is invalid.
 */
export function parseScreenFirstStepClassification(value: unknown): ScreenFirstStepClassification {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ScreenSessionError(
      'Screen first-step classification must be an object with mode "teach" or "do".',
      'SCREEN_SESSION_INPUT_INVALID',
    )
  }
  const record = value as Record<string, unknown>
  if (!isScreenRequestMode(record['mode'])) {
    throw new ScreenSessionError(
      `Screen first-step classification mode must be "teach" or "do", received ${JSON.stringify(record['mode'])}.`,
      'SCREEN_SESSION_INPUT_INVALID',
    )
  }
  const summaryRaw = record['summary']
  if (summaryRaw !== undefined && typeof summaryRaw !== 'string') {
    throw new ScreenSessionError(
      'Screen first-step classification summary must be a string when provided.',
      'SCREEN_SESSION_INPUT_INVALID',
    )
  }
  const trimmedSummary = summaryRaw?.trim()
  return {
    mode: record['mode'],
    ...(trimmedSummary !== undefined && trimmedSummary.length > 0 ? { summary: trimmedSummary } : {}),
  }
}

/**
 * Register the `screen-session:teach-or-do` system-prompt section whenever `ctx.systemPrompt`
 * is mounted. Emits guidance only for Sessions bound to a full-screen session whose prompt
 * has entered full-screen classification, preserving KV-cache stability across turns and
 * contributing zero tokens to non-screen conversations.
 * @param ctx - Host Cordis context.
 * @param isActiveForSession - predicate returning true when the section applies to `sessionId`.
 */
export function registerScreenTeachOrDoPromptSection(
  ctx: Context,
  isActiveForSession: (sessionId: SessionId) => boolean,
): void {
  ctx.inject(['systemPrompt'], (scope) => {
    scope.effect(() => scope.systemPrompt.section({
      name: SCREEN_TEACH_OR_DO_SECTION_NAME,
      order: scope.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE') + 10,
      interpolate: false,
      text: ({ agent }) => {
        if (agent === undefined) return ''
        return isActiveForSession(agent.session.id) ? SCREEN_TEACH_OR_DO_GUIDANCE : ''
      },
    }), 'screen-session.teach-or-do-prompt')
  })
}
