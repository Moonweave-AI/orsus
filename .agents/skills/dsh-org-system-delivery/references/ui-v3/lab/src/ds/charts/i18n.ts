/** Default copy for the chart kit (empty and loading states, summaries, status names). Callers may override any string through props. */
import { defineDict } from '../../i18n/index.ts'

defineDict('charts',
  {
    empty: 'No data yet', loading: 'Loading chart', hint: 'Use the arrow keys to move between data points.',
    'kind.area': 'Area chart', 'kind.line': 'Line chart', 'kind.bar': 'Bar chart', 'kind.donut': 'Donut chart', 'kind.radar': 'Radar chart', 'kind.funnel': 'Funnel chart',
    'kind.heatmap': 'Activity heatmap', 'kind.tracker': 'Status tracker', 'kind.sparkline': 'Trend line', 'kind.gauge': 'Gauge', 'kind.radial': 'Progress ring', 'kind.progress': 'Progress bar', 'kind.barlist': 'Ranked list',
    summary: '{kind}: {series} across {points} points.', seriesSummary: '{label} from {min} to {max}, latest {last}',
    total: 'Total', share: 'Share', of: 'of {max}', value: 'Value', category: 'Category', less: 'Less', more: 'More',
    'tracker.ok': 'Operational', 'tracker.warn': 'Degraded', 'tracker.down': 'Down', 'tracker.none': 'No data',
    'funnel.first': '{pct} of first stage', 'funnel.step': '{pct} from previous', 'funnel.stage': 'Stage',
    toggle: 'Toggle {label}', activity: '{n} contributions', activity_one: '{n} contribution',
  },
  {
    empty: '暂无数据', loading: '图表加载中', hint: '使用方向键在数据点之间移动。',
    'kind.area': '面积图', 'kind.line': '折线图', 'kind.bar': '柱状图', 'kind.donut': '环形图', 'kind.radar': '雷达图', 'kind.funnel': '漏斗图',
    'kind.heatmap': '活跃度热力图', 'kind.tracker': '状态追踪条', 'kind.sparkline': '趋势线', 'kind.gauge': '仪表盘', 'kind.radial': '环形进度', 'kind.progress': '进度条', 'kind.barlist': '排行列表',
    summary: '{kind}：{series}，共 {points} 个数据点。', seriesSummary: '{label} 范围 {min} 至 {max}，最新 {last}',
    total: '合计', share: '占比', of: '/ {max}', value: '数值', category: '类别', less: '少', more: '多',
    'tracker.ok': '正常', 'tracker.warn': '性能下降', 'tracker.down': '中断', 'tracker.none': '无数据',
    'funnel.first': '占首阶段 {pct}', 'funnel.step': '较上一阶段 {pct}', 'funnel.stage': '阶段',
    toggle: '切换 {label}', activity: '{n} 次贡献', activity_one: '{n} 次贡献',
  })
