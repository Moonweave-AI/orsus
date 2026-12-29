/** The words of a planned wave's request, which the chat and the inbox both show. */

/** Request of a planned wave as the Host stores it. */
export interface WaveNotice {
  /** `waveGate` and `waveReview` have a sentence of their own; the title of any other verb is the request itself. */
  readonly verb: string
  /** Display name of the person asked. */
  readonly actor: string
  readonly title: string
  /** Results the request waited for. */
  readonly slices?: readonly {
    readonly who: string
    readonly summary: string
    readonly state?: 'failed' | 'stopped' | undefined
  }[] | undefined
}

/** Reader's dictionary for {@link waveNoticeText}. */
export interface WaveWords {
  (key: 'wave.gatePrompt', params: { request: string }): string
  (key: 'wave.reviewPrompt', params: { names: string }): string
  (key: 'wave.completed' | 'wave.failed' | 'wave.stopped'): string
}

/**
 * Write a planned wave's request in the reader's language.
 * @param t - reader's dictionary.
 * @param notice - the stored request.
 * @returns who is asked for what, then the finished parts, one line each.
 */
export function waveNoticeText(t: WaveWords, notice: WaveNotice): string {
  const { verb, actor, title } = notice
  const prompt = verb === 'waveGate'
    ? t('wave.gatePrompt', { request: title })
    : verb === 'waveReview' ? t('wave.reviewPrompt', { names: title }) : title
  const lines = (notice.slices ?? []).map(({ who, summary, state }) => state === undefined
    ? `- ${who}: ${summary}`
    : `- ${who} (${t(`wave.${state}`)}): ${summary || t(`wave.${state}`)}`)
  const done = lines.length === 0 ? '' : `\n\n${t('wave.completed')}\n${lines.join('\n')}`
  return `@${actor} ${prompt}${done}`
}
