/** Insight area: Signals (G1) and Dashboards (G2). */
import { registerScreen } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { ROUTES } from '../../app/routes.ts'
import { Signals } from './Signals.tsx'
import { Dashboards } from './Dashboards.tsx'
import './i18n.ts'

const pkg = 'client-ui-goals-dashboards'
registerScreen({ id: 'signals.list', route: ROUTES.signals, area: 'insight', title: 'sig.title', component: Signals,
  meta: { package: pkg, i18nNs: 'client-ui-goals-dashboards (signals.*)', flows: ['G1'], slot: 'main#signals', files: { change: ['packages/client/client-ui-goals-dashboards/src/SignalsPage.tsx'], add: ['packages/client/client-ui-goals-dashboards/src/SignalRadar.tsx'] }, remotes: ['signalsPage.listStories', 'signalsPage.save'], status: 'live',
    notes: 'Radar (distance = relevance, angle = source, colour = severity) beside the story feed. Source and relevance filters. Timestamps use the locale formatter.' } })
registerScreen({ id: 'signals.story', route: ROUTES.signals + '/story/:id', sampleRoute: ROUTES.signals + '/story/sg-1', area: 'insight', title: 'sig.title', component: Signals,
  meta: { package: pkg, i18nNs: 'client-ui-goals-dashboards (signals.*)', flows: ['G1'], slot: 'sheet', files: { change: ['packages/client/client-ui-goals-dashboards/src/SignalsPage.tsx'], add: [] }, remotes: ['signalsPage.save', 'space.saveTask'], status: 'live', notes: 'Story sheet: save or unsave, make a task (then open it).' } })
registerScreen({ id: 'signals.sources', route: ROUTES.signals + '/sources', area: 'insight', title: 'sig.sources', component: Signals,
  meta: { package: pkg, i18nNs: 'client-ui-goals-dashboards (signals.*)', flows: ['G1'], slot: 'dialog', files: { change: ['packages/experimental/client-ui-goals-dashboards/src/signals/controller.ts'], add: [] }, remotes: ['signalsPage.listSources', 'signalsPage.setSourceMuted', 'signalsPage.addSource', 'signalsPage.removeSource'], status: 'live', notes: 'Backed by signalsPage.listSources/setSourceMuted/addSource/removeSource Host Remotes.' } })
registerScreen({ id: 'dashboards.list', route: ROUTES.dashboards, area: 'insight', title: 'dash.title', component: Dashboards,
  meta: { package: pkg, i18nNs: 'client-ui-goals-dashboards (dashboards.*)', flows: ['G2'], slot: 'main#dashboards', files: { change: ['packages/client/client-ui-goals-dashboards/src/DashboardsPage.tsx'], add: [] }, remotes: ['dashboardPage.list', 'dashboardPage.create'], status: 'live', notes: 'Dashboard list with summary and card counts; create in a dialog.' } })
registerScreen({ id: 'dashboards.new', route: ROUTES.dashboards + '/new', area: 'insight', title: 'dash.new', component: Dashboards,
  meta: { package: pkg, i18nNs: 'client-ui-goals-dashboards (dashboards.*)', flows: ['G2'], slot: 'dialog', files: { change: [], add: [] }, remotes: ['dashboardPage.create'], status: 'live', notes: 'Create dialog.' } })
registerScreen({ id: 'dashboards.detail', route: ROUTES.dashboards + '/:id', sampleRoute: ROUTES.dashboards + '/db-1', area: 'insight', title: 'dash.title', component: Dashboards,
  meta: { package: pkg, i18nNs: 'client-ui-goals-dashboards (dashboards.*)', flows: ['G2'], slot: 'main#dashboards', files: { change: ['packages/client/client-ui-goals-dashboards/src/DashboardPage.tsx'], add: ['packages/client/client-ui-goals-dashboards/src/DashCharts.tsx'] }, remotes: ['dashboardPage.get', 'dashboardPage.save', 'dashboardPage.rewriteSummary'], status: 'live',
    notes: 'Stat strip (P23), charts (P24: line, bar, donut, heatmap with direct labels), arrange mode, add card, rewrite summary, share, delete with undo.' } })

registerFlow({ id: 'G1', area: 'G', title: { en: 'Signals', zh: '信号' }, steps: [
  { route: ROUTES.signals, caption: { en: 'The radar puts the most relevant stories near the centre. Filter by source or relevance.', zh: '雷达把最相关的动态放在靠近中心的位置。可按来源或相关度筛选。' } },
  { route: ROUTES.signals + '/story/sg-1', caption: { en: 'Open a story to save it or turn it into a task.', zh: '打开动态后可收藏，或转为任务。' } },
  { route: ROUTES.signals + '/sources', caption: { en: 'Choose which sources feed the radar (browser-only until the Host supports it).', zh: '选择哪些来源进入雷达（Host 支持前仅保存在浏览器）。' } },
] })
registerFlow({ id: 'G2', area: 'G', title: { en: 'Dashboards', zh: '仪表盘' }, steps: [
  { route: ROUTES.dashboards, caption: { en: 'Every dashboard with its summary.', zh: '所有仪表盘及其摘要。' } },
  { route: ROUTES.dashboards + '/new', caption: { en: 'Create one with a name.', zh: '输入名称即可创建。' } },
  { route: ROUTES.dashboards + '/db-1', caption: { en: 'Stat strip on top, charts below. Arrange, add cards, rewrite the summary or share.', zh: '顶部是指标条，下面是图表。可排列、添加卡片、重写摘要或共享。' } },
] })
