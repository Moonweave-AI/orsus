/**
 * One `openui` fence of an assistant answer. While the fence grows, finished parts stay mounted and the block never
 * gets shorter. A complete block that yields nothing drawable shows its source as code.
 */

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { CodeBlock, useMarkdownDelegate } from '@moonweaveai/orsus-client-ui-primitives'
import { createParser } from '@openuidev/lang-core'
import { Renderer, type ActionEvent } from '@openuidev/react-lang'
import { LIMITS } from '../schema.ts'
import { outcomeOf } from './actions.ts'
import { InterfaceContext } from './context.ts'
import { library } from './library.ts'
import { expandsSafely, withoutOpenName } from './program.ts'
import type { Translate } from './locales.ts'
import { withinNodeBudget } from './values.ts'
import css from './interface.module.css'

/** Props of {@link InterfaceBlock}. */
export interface InterfaceBlockProps {
  /** Source of the fence so far. */
  readonly code: string
  /** Fence language. */
  readonly lang: string
  /** The message is still being written. */
  readonly streaming: boolean
  /** The fence has its closing line, or the message is complete. */
  readonly closed: boolean
  /** This package's translator. */
  readonly t: Translate
}

const parser = createParser(library.toJSONSchema(), library.root)
const ignore = (): void => {}

/**
 * Judge a complete block.
 * @param code - its source.
 * @returns `broken` when nothing can be drawn, `partial` when parts were dropped, otherwise `ok`.
 */
function judge(code: string, growing: boolean): 'ok' | 'partial' | 'broken' {
  // Checked before parsing: the parser itself writes every name out.
  if (code.length > LIMITS.source || !expandsSafely(code)) return 'broken'
  const { root, meta } = parser.parse(code)
  if (root !== null && !withinNodeBudget(root)) return 'broken'
  if (growing) return 'ok'
  if (root === null) return 'broken'
  return meta.errors.length > 0 || meta.unresolved.length > 0 || meta.incomplete ? 'partial' : 'ok'
}

/**
 * Draw one fence.
 * @param props - the fence, its progress, and copy.
 * @returns the drawn parts, or the source as code with one line saying why.
 */
export function InterfaceBlock({ code, lang, streaming, closed, t }: InterfaceBlockProps): ReactNode {
  const { onActionPrompt, openExternalLink } = useMarkdownDelegate()
  const [refused, setRefused] = useState(false)
  const growing = streaming && !closed
  const drawn = useMemo(() => growing ? withoutOpenName(code) : code, [code, growing])
  const verdict = useMemo(() => judge(drawn, growing), [drawn, growing])

  const openUrl = useCallback((url: string) => {
    if (openExternalLink === undefined) window.open(url, '_blank', 'noopener,noreferrer')
    else openExternalLink(url)
  }, [openExternalLink])
  const refuse = useCallback(() => { setRefused(true) }, [])
  const onAction = useCallback((event: ActionEvent) => {
    const outcome = outcomeOf(event, t)
    setRefused(outcome.kind === 'refused')
    if (outcome.kind === 'open') openUrl(outcome.url)
    if (outcome.kind === 'say') onActionPrompt?.(outcome.text)
  }, [onActionPrompt, openUrl, t])
  // Only a block first seen while its message was arriving draws in; one opened later shows its last state at once.
  const [arrived] = useState(streaming)
  const entrance = arrived && streaming
  const context = useMemo(
    () => ({ t, openUrl, canSay: onActionPrompt !== undefined, refuse, entrance }),
    [t, openUrl, onActionPrompt, refuse, entrance],
  )

  // While the fence grows the block keeps the largest height it had, so text below it never jumps back up.
  const frame = useRef<HTMLDivElement>(null)
  const reserved = useRef(0)
  useLayoutEffect(() => {
    const element = frame.current
    if (element === null) return
    if (!growing) {
      reserved.current = 0
      element.style.minHeight = ''
      return
    }
    reserved.current = Math.max(reserved.current, element.offsetHeight)
    if (reserved.current > 0) element.style.minHeight = `${reserved.current}px`
  })

  if (verdict === 'broken') {
    return (
      <div className={css.broken}>
        <CodeBlock code={code} lang={lang} copyLabel={t('code.copy')} copiedLabel={t('code.copied')} />
        <p className={css.note}>{t('block.broken')}</p>
      </div>
    )
  }
  return (
    <InterfaceContext.Provider value={context}>
      <div ref={frame} className={css.block} data-openui-block="" data-growing={growing || undefined}
        data-entrance={entrance || undefined} aria-busy={growing}>
        {growing && <span className={css.pending} role="status">{t('block.drawing')}</span>}
        <Renderer response={drawn} library={library} isStreaming={growing} onAction={onAction} onError={ignore}
          publishObservability={false} />
        {verdict === 'partial' && <p className={css.note}>{t('block.partial')}</p>}
        {refused && <p className={css.note} role="alert">{t('action.refused')}</p>}
      </div>
    </InterfaceContext.Provider>
  )
}
