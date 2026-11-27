/** The tool call one approval item decides: plugin, tool, and the whole argument text, rendered as inert text. */

import type { ReactNode } from 'react'
import css from './Inbox.module.css'
import type { InboxTranslate } from './model.ts'
import { argumentText, revealHidden } from './tool-call-text.ts'
import type { InboxToolCallView } from './types.ts'

/**
 * Show what approving the item lets the agent run. The argument block grows with its content and scrolls with the
 * detail, so the whole text is reachable.
 * @param props - the stored call and the translator.
 * @returns the call section.
 */
export function ToolCallDetail({ call, t }: { readonly call: InboxToolCallView; readonly t: InboxTranslate }): ReactNode {
  const args = call.arguments === undefined || call.arguments === '' ? undefined : argumentText(call.arguments)
  return (
    <section className={css.toolCall} aria-labelledby="inbox-tool-call-title">
      <h3 id="inbox-tool-call-title" className={css.basisTitle}>{t('toolCall.title')}</h3>
      <p className={css.field}>
        <span className={css.fieldName}>{t('toolCall.plugin')}</span>
        {call.pluginId === undefined ? <span>{t('toolCall.pluginMissing')}</span>
          : <InertText text={call.pluginId} t={t} />}
      </p>
      <p className={css.field}>
        <span className={css.fieldName}>{t('toolCall.tool')}</span>
        <InertText text={call.toolName} t={t} />
      </p>
      <h4 className={css.toolCallLabel}>{t('toolCall.arguments')}</h4>
      {args === undefined ? <p className={css.toolCallWarning}>{t('toolCall.argumentsMissing')}</p> : <>
        {args.valid ? null : <p className={css.toolCallWarning}>{t('toolCall.argumentsInvalid')}</p>}
        <pre className={css.toolCallArguments}><InertText text={args.text} t={t} /></pre>
      </>}
    </section>
  )
}

/** Text nodes only, in stored order, with disguising characters replaced by a marked code point. */
function InertText({ text, t }: { readonly text: string; readonly t: InboxTranslate }): ReactNode {
  return (
    <bdo dir="ltr" className={css.inert}>
      {revealHidden(text).map((segment, index) => segment.kind === 'text' ? segment.text
        : <mark key={index} className={css.hiddenCharacter} title={t('toolCall.hiddenCharacter', { code: segment.code })}>
          {segment.code}
        </mark>)}
    </bdo>
  )
}
