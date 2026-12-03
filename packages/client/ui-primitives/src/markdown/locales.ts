/**
 * Locale-owned copy for Intelligent UI widgets, artifact previews, research
 * cards, and inline citations. Callers may pass overrides through
 * `MarkdownLabels.intelligent`; defaults adapt cleanly between `zh` and `en`.
 */

/** Localized chrome copy for Intelligent UI blocks and widgets. */
export interface IntelligentUiLabels {
  /** Tab label for rendered visual preview (Mermaid, SVG, HTML). */
  readonly preview: string
  /** Tab label for raw source code view. */
  readonly code: string
  /** Loading label shown while a declarative UI block is streaming. */
  readonly streamingCard: string
  /** Sub-caption shown inside a streaming UI skeleton card. */
  readonly streamingHint: string
  /** Badge label for Mermaid diagram artifacts. */
  readonly diagramBadge: string
  /** Badge label for SVG graphic artifacts. */
  readonly svgBadge: string
  /** Badge label for sandboxed HTML interactive artifacts. */
  readonly htmlBadge: string
  /** Accessible title for sandboxed HTML preview iframes. */
  readonly htmlSandboxTitle: string
  /** Label shown when an SVG or Mermaid payload cannot be rendered safely. */
  readonly renderFallback: string
  /** Default label for external resource links when none is provided. */
  readonly openSource: string
  /** Accessible prefix for citation pills. */
  readonly citationAria: string
  /** Legend heading / aria label for spatial-map diagrams. */
  readonly legendAria: string
  /** Close button label for interactive detail popovers. */
  readonly closeDetail: string
  /** Accessible label for interactive selector option lists. */
  readonly optionsAria: string
  /** Prefix label for live calculator/slider readouts. */
  readonly resultLabel: string
  /** Label for recommended/highlighted option badge. */
  readonly recommended: string
}

/** Simplified Chinese dictionary for Intelligent UI surfaces. */
export const intelligentUiZh: IntelligentUiLabels = {
  preview: '预览',
  code: '代码',
  streamingCard: '正在生成交互视图…',
  streamingHint: '内容流式传输完成后将自动呈现',
  diagramBadge: '图表',
  svgBadge: 'SVG 图形',
  htmlBadge: 'HTML 预览',
  htmlSandboxTitle: '沙箱 HTML 预览',
  renderFallback: '无法预览此内容，已切换为源代码视图。',
  openSource: '查看来源',
  citationAria: '打开参考来源',
  legendAria: '图例',
  closeDetail: '关闭详情',
  optionsAria: '可选项列表',
  resultLabel: '计算结果',
  recommended: '推荐',
}

/** English dictionary for Intelligent UI surfaces. */
export const intelligentUiEn: IntelligentUiLabels = {
  preview: 'Preview',
  code: 'Code',
  streamingCard: 'Generating interactive view…',
  streamingHint: 'The interactive card will appear as soon as data settles',
  diagramBadge: 'Diagram',
  svgBadge: 'SVG Graphic',
  htmlBadge: 'HTML Preview',
  htmlSandboxTitle: 'Sandboxed HTML preview',
  renderFallback: 'Preview unavailable; showing source code instead.',
  openSource: 'Open source',
  citationAria: 'Open reference source',
  legendAria: 'Legend',
  closeDetail: 'Close details',
  optionsAria: 'Selectable options',
  resultLabel: 'Result',
  recommended: 'Recommended',
}

/**
 * Brand presentation metadata for recognized web domains used on research
 * cards, entity cards, and inline citation pills.
 */
export interface DomainBrandInfo {
  /** Short human-readable brand name shown in badges and citation pills. */
  readonly name: string
  /** Single-letter or short monogram glyph rendered inside the brand dot. */
  readonly monogram: string
  /** Semantic color tone token key. */
  readonly tone: 'arxiv' | 'bilibili' | 'github' | 'huggingface' | 'youtube' | 'jd' | 'wechat' | 'xhs' | 'wiki' | 'generic'
}

const DOMAIN_BRAND_TABLE: ReadonlyArray<readonly [RegExp, DomainBrandInfo]> = [
  [/(?:^|\.)arxiv\.org$/i, { name: 'arXiv', monogram: 'aX', tone: 'arxiv' }],
  [/(?:^|\.)(?:bilibili\.com|b23\.tv)$/i, { name: 'Bilibili', monogram: 'B', tone: 'bilibili' }],
  [/(?:^|\.)github\.com$/i, { name: 'GitHub', monogram: 'GH', tone: 'github' }],
  [/(?:^|\.)huggingface\.co$/i, { name: 'HuggingFace', monogram: 'HF', tone: 'huggingface' }],
  [/(?:^|\.)(?:youtube\.com|youtu\.be)$/i, { name: 'YouTube', monogram: 'YT', tone: 'youtube' }],
  [/(?:^|\.)(?:jd\.com|3\.cn)$/i, { name: 'JD', monogram: 'JD', tone: 'jd' }],
  [/(?:^|\.)(?:mp\.weixin\.qq\.com|weixin\.qq\.com)$/i, { name: 'WeChat', monogram: 'W', tone: 'wechat' }],
  [/(?:^|\.)(?:xiaohongshu\.com|xhslink\.com)$/i, { name: 'Xiaohongshu', monogram: 'R', tone: 'xhs' }],
  [/(?:^|\.)wikipedia\.org$/i, { name: 'Wikipedia', monogram: 'W', tone: 'wiki' }],
]

/**
 * Resolve brand metadata for a URL or hostname.
 * @param urlOrHost - Full HTTP(S) URL or bare domain string.
 * @returns Matched brand metadata and normalized hostname.
 */
export function resolveDomainBrand(urlOrHost: string): { readonly host: string; readonly brand: DomainBrandInfo } {
  let host = urlOrHost.trim()
  try {
    host = new URL(urlOrHost).hostname
  } catch {
    // Bare hostname inputs are not full URLs; strip leading protocol/path fragments defensively.
    host = host.replace(/^https?:\/\//i, '').split(/[/?#]/u)[0] ?? host
  }
  const normalized = host.replace(/^www\./i, '')
  for (const [pattern, brand] of DOMAIN_BRAND_TABLE) {
    if (pattern.test(normalized)) return { host: normalized, brand }
  }
  const firstChar = normalized.charAt(0).toUpperCase() || 'W'
  return {
    host: normalized,
    brand: { name: normalized || 'web', monogram: firstChar, tone: 'generic' },
  }
}

/** Default English Markdown chrome labels used when IntelligentMarkdown omits `labels`. */
export const defaultIntelligentMarkdownLabels = {
  code: { copyLabel: 'Copy', copiedLabel: 'Copied' },
  footnotes: 'Footnotes',
  intelligent: intelligentUiEn,
}

/**
 * Resolve complete Intelligent UI labels from optional caller overrides and
 * existing Markdown chrome strings (selecting `zh` when CJK copy is present).
 * @param overrides - Partial localized labels provided by the host package.
 * @param copyLabelHint - Existing copy-button label used to infer locale when overrides are omitted.
 * @returns Complete localized labels object.
 */
export function resolveIntelligentUiLabels(
  overrides?: Partial<IntelligentUiLabels>,
  copyLabelHint?: string,
): IntelligentUiLabels {
  const base = copyLabelHint !== undefined && /[\u3400-\u9fff]/u.test(copyLabelHint)
    ? intelligentUiZh
    : intelligentUiEn
  if (overrides === undefined) return base
  return { ...base, ...overrides }
}
