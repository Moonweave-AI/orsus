import { defineDict } from '../../i18n/index.ts'

defineDict('dash', {
  'type.area': 'Area', 'type.stacked': 'Stacked bar', 'type.barlist': 'Ranking', 'type.radial': 'Progress ring', 'type.gauge': 'Gauge', 'type.funnel': 'Funnel', 'type.radar': 'Radar', 'type.tracker': 'Tracker', vsPrior: 'vs previous period',
}, {
  'type.area': '面积', 'type.stacked': '堆叠柱状', 'type.barlist': '排行', 'type.radial': '进度环', 'type.gauge': '仪表盘', 'type.funnel': '漏斗', 'type.radar': '雷达', 'type.tracker': '状态条', vsPrior: '较上一周期',
})

defineDict('sig', {
  'radar.sub': 'Closer to the centre means more relevant', bySource: 'Stories by source', 'kpi.urgent': 'Urgent', 'kpi.needsLook': 'Needs a look today', 'kpi.calm': 'Nothing urgent', 'kpi.watch': 'To watch', 'kpi.watchBody': 'Worth a second look', 'kpi.avg': 'Average relevance', 'kpi.avgBody': 'of shown stories', 'kpi.tasks': 'Turned into tasks', 'kpi.tasksBody': 'of shown stories',
}, {
  'radar.sub': '越靠近中心，相关度越高', bySource: '各来源动态数', 'kpi.urgent': '紧急', 'kpi.needsLook': '今天需要看一眼', 'kpi.calm': '没有紧急项', 'kpi.watch': '留意', 'kpi.watchBody': '值得再看一眼', 'kpi.avg': '平均相关度', 'kpi.avgBody': '当前显示的动态', 'kpi.tasks': '已转为任务', 'kpi.tasksBody': '当前显示的动态',
})
