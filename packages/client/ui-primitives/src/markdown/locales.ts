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
  /** Badge label for SVG drawings. */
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
  /** Default label for info callouts. */
  readonly calloutInfo: string
  /** Default label for tip callouts. */
  readonly calloutTip: string
  /** Default label for warning callouts. */
  readonly calloutWarning: string
  /** Default label for danger callouts. */
  readonly calloutDanger: string
  /** Default label for note callouts. */
  readonly calloutNote: string
  /** Status badge label for completed timeline milestones. */
  readonly statusDone: string
  /** Status badge label for active/in-progress timeline milestones. */
  readonly statusActive: string
  /** Status badge label for pending timeline milestones. */
  readonly statusPending: string
  /** Status badge label for blocked timeline milestones. */
  readonly statusBlocked: string
  /** Placeholder text for data-table live search filter input. */
  readonly searchPlaceholder: string
  /** Accessible label for clearing the data-table search filter. */
  readonly clearFilter: string
  /** Empty-state text when data-table filtering yields zero matching rows. */
  readonly noMatchingRows: string
  /** Accessible sort direction description for ascending column sort. */
  readonly sortAscending: string
  /** Accessible sort direction description for descending column sort. */
  readonly sortDescending: string
  /** Accessible sort hint for unsorted sortable columns. */
  readonly sortUnsorted: string
  /** View toggle label for unified diff presentation. */
  readonly diffUnified: string
  /** View toggle label for side-by-side split diff presentation. */
  readonly diffSplit: string
  /** Column header label for the before side in split diff view. */
  readonly diffBefore: string
  /** Column header label for the after side in split diff view. */
  readonly diffAfter: string
  /** Accessible button label for the previous carousel slide. */
  readonly carouselPrevious: string
  /** Accessible button label for the next carousel slide. */
  readonly carouselNext: string
  /** Accessible region label for carousel slide indicator navigation. */
  readonly carouselNavigation: string
  /** Confirmation feedback label when an action button copies its prompt. */
  readonly actionCopied: string
  /** Accessible button label for Mermaid zoom out control. */
  readonly zoomOut: string
  /** Accessible button label for Mermaid zoom reset control. */
  readonly zoomReset: string
  /** Accessible button label for Mermaid zoom in control. */
  readonly zoomIn: string
  /** Button label to expand a sandboxed HTML preview frame. */
  readonly htmlExpand: string
  /** Button label to collapse an expanded sandboxed HTML preview frame. */
  readonly htmlCollapse: string
  /** Button label to reset a sandboxed HTML preview frame. */
  readonly htmlReset: string
  /** Notice shown when a nested layout exceeds maximum recursion depth. */
  readonly nestedLimitNotice: string
  /** Count of additional rows or diff lines currently hidden below the fold. */
  readonly hiddenRows: (count: number) => string
  /** Button label to reveal the next batch of hidden table or diff rows. */
  readonly showMoreRows: string
}

/** Simplified Chinese dictionary for Intelligent UI surfaces. */
export const intelligentUiZh: IntelligentUiLabels = {
  preview: '预览',
  code: '代码',
  streamingCard: '正在生成交互视图…',
  streamingHint: '内容流式传输完成后将自动呈现',
  diagramBadge: '图表',
  svgBadge: '图形',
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
  calloutInfo: '信息',
  calloutTip: '建议',
  calloutWarning: '注意',
  calloutDanger: '警告',
  calloutNote: '备注',
  statusDone: '已完成',
  statusActive: '进行中',
  statusPending: '待处理',
  statusBlocked: '已阻塞',
  searchPlaceholder: '搜索表格内容…',
  clearFilter: '清除筛选',
  noMatchingRows: '没有匹配的行',
  sortAscending: '升序排列',
  sortDescending: '降序排列',
  sortUnsorted: '点击排序',
  diffUnified: '合并视图',
  diffSplit: '分栏视图',
  diffBefore: '修改前',
  diffAfter: '修改后',
  carouselPrevious: '上一页',
  carouselNext: '下一页',
  carouselNavigation: '幻灯片导航',
  actionCopied: '已复制提示词',
  zoomOut: '缩小',
  zoomReset: '重置缩放',
  zoomIn: '放大',
  htmlExpand: '展开',
  htmlCollapse: '收起',
  htmlReset: '重置',
  nestedLimitNotice: '已达到嵌套布局最大深度',
  hiddenRows: count => `还有 ${count} 行未显示`,
  showMoreRows: '显示更多',
}

/** English dictionary for Intelligent UI surfaces. */
export const intelligentUiEn: IntelligentUiLabels = {
  preview: 'Preview',
  code: 'Code',
  streamingCard: 'Generating interactive view…',
  streamingHint: 'The interactive card will appear as soon as data settles',
  diagramBadge: 'Diagram',
  svgBadge: 'Drawing',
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
  calloutInfo: 'Info',
  calloutTip: 'Tip',
  calloutWarning: 'Warning',
  calloutDanger: 'Danger',
  calloutNote: 'Note',
  statusDone: 'Done',
  statusActive: 'Active',
  statusPending: 'Pending',
  statusBlocked: 'Blocked',
  searchPlaceholder: 'Filter rows…',
  clearFilter: 'Clear filter',
  noMatchingRows: 'No matching rows',
  sortAscending: 'Sorted ascending',
  sortDescending: 'Sorted descending',
  sortUnsorted: 'Click to sort',
  diffUnified: 'Unified',
  diffSplit: 'Split',
  diffBefore: 'Before',
  diffAfter: 'After',
  carouselPrevious: 'Previous slide',
  carouselNext: 'Next slide',
  carouselNavigation: 'Slide navigation',
  actionCopied: 'Prompt copied',
  zoomOut: 'Zoom out',
  zoomReset: 'Reset zoom',
  zoomIn: 'Zoom in',
  htmlExpand: 'Expand',
  htmlCollapse: 'Collapse',
  htmlReset: 'Reset',
  nestedLimitNotice: 'Maximum nested layout depth reached',
  hiddenRows: count => `${count} more rows hidden`,
  showMoreRows: 'Show more',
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
 * Build generic brand metadata from a plain title without domain matching.
 * @param fallbackTitle - Optional title or label used for the monogram.
 * @returns Generic brand metadata with neutral tone.
 */
export function genericTitleBrand(fallbackTitle?: string): DomainBrandInfo {
  const clean = fallbackTitle?.trim() ?? ''
  const monogram = clean.charAt(0).toUpperCase() || 'W'
  return { name: clean || 'web', monogram, tone: 'generic' }
}

/**
 * Resolve brand metadata for a URL or hostname.
 * @param urlOrHost - Full HTTP(S) URL or bare domain string.
 * @returns Matched brand metadata and normalized hostname.
 */
export function resolveDomainBrand(urlOrHost: string): { readonly host: string; readonly brand: DomainBrandInfo } {
  let host = urlOrHost.trim()
  try {
    const parsed = new URL(urlOrHost)
    if (parsed.username !== '' || parsed.password !== '') {
      return { host: '', brand: { name: 'web', monogram: 'W', tone: 'generic' } }
    }
    host = parsed.hostname
  } catch {
    // Bare hostname inputs are not full URLs; strip leading protocol/path fragments defensively.
    if (host.includes('@')) {
      return { host: '', brand: { name: 'web', monogram: 'W', tone: 'generic' } }
    }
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
