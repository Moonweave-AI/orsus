/**
 * Markdown rendering primitives, Streamdown streaming healer, and Intelligent
 * UI generative widget & artifact renderers.
 */

export { CodeBlock } from './CodeBlock.tsx'
export type { CodeBlockProps } from './CodeBlock.tsx'
export { JsonBlock } from './JsonBlock.tsx'
export { MarkdownDelegateProvider } from './MarkdownDelegate.tsx'
export type { MarkdownDelegate, MarkdownDelegateProviderProps, MarkdownExternalLinkHandler } from './MarkdownDelegate.tsx'
export { IntelligentMarkdown, MarkdownText } from './MarkdownText.tsx'
export type {
  IntelligentMarkdownProps,
  MarkdownCodeLabels,
  MarkdownFileMentions,
  MarkdownLabels,
  MarkdownPathImages,
  MarkdownTextProps,
} from './MarkdownText.tsx'
export {
  InlineCitationPill,
  IntelligentArtifactBlock,
  IntelligentWidgetBlock,
  ResearchListCards,
  sanitizeSvgMarkup,
  tryParseResearchList,
} from './IntelligentWidgets.tsx'
export type {
  InlineCitationPillProps,
  IntelligentArtifactBlockProps,
  IntelligentWidgetBlockProps,
  ResearchListCardsProps,
  ResearchListItem,
} from './IntelligentWidgets.tsx'
export {
  defaultIntelligentMarkdownLabels,
  intelligentUiEn,
  intelligentUiZh,
  resolveDomainBrand,
  resolveIntelligentUiLabels,
} from './locales.ts'
export type { DomainBrandInfo, IntelligentUiLabels } from './locales.ts'
export {
  INTELLIGENT_UI_FENCE_LANGS,
  analyzeStreamingMarkdown,
  healStreamingMarkdown,
} from './streamdown.ts'
export type { StreamingMarkdownAnalysis } from './streamdown.ts'
export { extractMarkdownPlainText } from './plain-text.ts'
export type { MarkdownPlainTextMode, MarkdownPlainTextOptions } from './plain-text.ts'
