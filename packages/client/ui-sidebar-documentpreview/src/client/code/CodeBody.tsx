/** Incrementally highlighted source; the document owner supplies the accumulated text and wrap preference. */
import type { ReactNode, RefCallback } from 'react'
import type { PropsLocale } from '@moonweaveai/cantilune-client-ui-slots'
import { CodeBlock, languageForPath } from '@moonweaveai/cantilune-client-ui-primitives'
import { parseFileAddress } from '@moonweaveai/cantilune-util-workspace-path'
import type { DocumentPreviewProps } from '../document/contract.ts'
import type {} from './locales.ts'
import css from './CodeBody.module.css'

/** Document owner props and this renderer's localized controls. */
export type CodeBodyProps = DocumentPreviewProps & PropsLocale<'sidebarCodePreview'>

/** @param props - accumulated document contents and framework props. @returns one stable CodeBlock, or no body for byte contents. */
export function CodeBody({ resourceAddress, content, wrap, scrollportRef, t }: CodeBodyProps): ReactNode {
  if (content.kind !== 'text') return null
  const file = parseFileAddress(resourceAddress)
  if (file === undefined) throw new Error(`ui-sidebar-documentpreview: not a file address "${resourceAddress}"`)
  return <CodeContent path={file.path} text={content.text} streaming={!content.eof} wrap={wrap}
    scrollportRef={scrollportRef} t={t} />
}

/**
 * Present a loaded source file using the filename's syntax.
 * @param props - filename, source, viewing preferences and localized labels.
 * @returns The shared code block.
 */
export function CodeContent({ path, text, streaming = false, wrap = false, scrollportRef, t }: PropsLocale<'sidebarCodePreview'> & {
  readonly path: string
  readonly text: string
  readonly streaming?: boolean
  readonly wrap?: boolean
  readonly scrollportRef?: RefCallback<HTMLElement>
}): ReactNode {
  return (
    <div className={css.renderer} data-code-preview data-wrap={wrap}>
      <CodeBlock
        className={css.code}
        {...scrollportRef === undefined ? {} : { contentRef: scrollportRef }}
        code={text}
        lang={languageForPath(path)}
        streaming={streaming}
        wrap={wrap}
        lineNumbers
        copyLabel={t('copy')}
        copiedLabel={t('copied')}
        toolbarLabels={{ codeLabel: t('codeBlock.title'), wrapLabel: t('codeBlock.wrap'), unwrapLabel: t('codeBlock.unwrap') }}
      />
    </div>
  )
}
