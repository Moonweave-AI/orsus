/**
 * Reply-language context: tells every agent which language to answer in,
 * following the member's stored preference. The text enters the system prompt,
 * which the session log records, so the model-visible change is reconstructable.
 *
 * @module @moonweaveai/cantilune-reply-language
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-system-prompt'
import type {} from '@moonweaveai/cantilune-member-preferences'
import { observeActiveAccountUserId, resolveVerifiedSpaceMemberId } from '@moonweaveai/cantilune-member-preferences/member-identity'
import type { MemberPreferencesView } from '@moonweaveai/cantilune-member-preferences/types'
import z from '@moonweaveai/schemastery'

/** Cordis plugin name. */
export const name = 'reply-language'

/** Services read by the context. */
export const inject = ['systemPrompt', 'memberPreferences']

/** Which member's preference the Host's agents follow. */
export interface Config {
  /** Member whose reply-language preference applies; the single-owner Host uses `owner`. */
  member: string
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({ member: z.string().default('owner') })

const LANGUAGE_NAMES = { en: 'English', zh: 'Simplified Chinese' } as const

/**
 * Render the prompt fragment for one member's preferences.
 * @param view - the member's preferences.
 * @returns the fragment, or an empty string when agents should match the user's message.
 */
export function replyLanguageText(view: Pick<MemberPreferencesView, 'replyLanguage' | 'region'>): string {
  const choice = view.replyLanguage === 'match-interface' ? view.region.interfaceLanguage : view.replyLanguage
  if (choice !== 'en' && choice !== 'zh') return ''
  return `Reply in ${LANGUAGE_NAMES[choice]} unless the user explicitly asks for another language. Keep code, identifiers, file paths, and quoted text unchanged.`
}

/**
 * Register the context.
 * @param ctx - Host context.
 * @param config - validated plugin config.
 */
export function apply(ctx: Context, config: Config): void {
  let activeUserId: string | null = null
  observeActiveAccountUserId(ctx, (userId) => {
    activeUserId = userId
  })
  const resolveMember = (): string => {
    const invocation = ctx.get('invocation' as string) as { peer?: unknown } | undefined
    if (invocation?.peer !== undefined) {
      const verifiedPrincipalId = resolveVerifiedSpaceMemberId(ctx, invocation.peer)
      if (verifiedPrincipalId !== undefined) return verifiedPrincipalId
    }
    if (config.member === 'owner' && activeUserId !== null) return `account-${activeUserId}`
    return config.member
  }
  ctx.effect(() => ctx.systemPrompt.context({
    name: 'reply-language',
    order: ctx.systemPrompt.getContextOrder('REPLY_LANGUAGE'),
    interpolate: false,
    required: true,
    text: () => replyLanguageText(ctx.memberPreferences.get(resolveMember())),
  }), 'reply-language.context')
}
