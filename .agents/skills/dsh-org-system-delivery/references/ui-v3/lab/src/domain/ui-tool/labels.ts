/** Localized chrome for the real TerminalBlock, DiffBlock and MarkdownText primitives. */
import { useMemo } from 'react'
import type { TerminalBlockLabels } from '@prim/TerminalBlock.tsx'
import type { DiffBlockLabels } from '@prim/DiffBlock.tsx'
import type { MarkdownLabels } from '@prim/markdown/MarkdownText.tsx'
import { useLang, useT } from '../../i18n/index.ts'

export function useTerminalLabels(): TerminalBlockLabels {
  const lang = useLang(); const t = useT()
  return useMemo(() => ({ commandLine: (n) => t('conv.blk.commandLine', { n }), signal: (s) => t('conv.blk.signal', { s }), exitCode: (n) => t('conv.blk.exit', { n }), noExitCode: t('conv.blk.noExit'), running: t('conv.blk.running'), failed: t('conv.blk.failed'), done: t('conv.blk.done'), copy: t('conv.copy'), copied: t('conv.copied'), noOutput: t('conv.blk.noOutput'), collapseAria: t('conv.blk.collapse'), collapse: t('conv.blk.collapse'), expandAria: (n) => t('conv.blk.expandLines', { n }), expand: (n) => t('conv.blk.expandLines', { n }) }), [lang]) // eslint-disable-line react-hooks/exhaustive-deps
}
export function useDiffLabels(): DiffBlockLabels {
  const lang = useLang(); const t = useT()
  return useMemo(() => ({ copy: t('conv.copy'), copied: t('conv.copied'), collapseAria: t('conv.blk.collapse'), collapse: t('conv.blk.collapse'), expandAria: (n) => t('conv.blk.expandLines', { n }), expand: (n) => t('conv.blk.expandLines', { n }), codeLabel: t('conv.blk.code'), wrapLabel: t('conv.blk.wrap'), unwrapLabel: t('conv.blk.unwrap') }), [lang]) // eslint-disable-line react-hooks/exhaustive-deps
}
export function useMarkdownLabels(): MarkdownLabels {
  const lang = useLang(); const t = useT()
  return useMemo(() => ({ footnotes: t('conv.blk.footnotes'), code: { copyLabel: t('conv.copy'), copiedLabel: t('conv.copied'), toolbarLabels: { codeLabel: t('conv.blk.code'), wrapLabel: t('conv.blk.wrap'), unwrapLabel: t('conv.blk.unwrap') } } }), [lang]) // eslint-disable-line react-hooks/exhaustive-deps
}
