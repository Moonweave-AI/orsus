/**
 * Markdown rendering primitives, Streamdown streaming healer, and Intelligent
 * UI generative widget & artifact renderers.
 */

export { CodeBlock } from './CodeBlock.tsx'
export type { CodeBlockProps } from './CodeBlock.tsx'
export { JsonBlock } from './JsonBlock.tsx'
export { MarkdownDelegateProvider } from './MarkdownDelegate.tsx'
export type {
  MarkdownActionPromptHandler,
  MarkdownActionPromptMeta,
  MarkdownDelegate,
  MarkdownDelegateProviderProps,
  MarkdownExternalLinkHandler,
  MarkdownUrlFilter,
} from './MarkdownDelegate.tsx'
export { IntelligentMarkdown, MarkdownText, StreamingRenderer } from './MarkdownText.tsx'
export { renderMermaidSvg } from './mermaid.tsx'
export type { MermaidDiagramKind, RenderedMermaidDiagram } from './mermaid.tsx'
export {
  HTML_ARTIFACT_CSP,
  HTML_HEIGHT_MESSAGE_TYPE,
  HTML_PREVIEW_DEFAULT_HEIGHT,
  HTML_PREVIEW_MAX_HEIGHT,
  HTML_PREVIEW_MIN_HEIGHT,
  HTML_THEME_MESSAGE_TYPE,
  buildHardenedHtmlSrcdoc,
  collectOrsusThemeVars,
  parseHtmlHeightMessage,
} from './html-preview.ts'
export type { OrsusThemeSnapshot } from './html-preview.ts'
export { MAX_WIDGET_DEPTH } from './rich-widgets.tsx'
export type { ActionItemSpec } from './rich-widgets.tsx'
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
