/** Insight area: Dashboards (Signals completely removed). */
import { registerScreen } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { ROUTES } from '../../app/routes.ts'
import { Dashboards } from './Dashboards.tsx'
import './i18n.ts'

const pkg = 'client-ui-goals-dashboards'
registerScreen({ id: 'dashboards.list', route: ROUTES.dashboards, area: 'insight', title: 'dash.title', component: Dashboards,
  meta: { package: pkg, i18nNs: 'client-ui-goals-dashboards (dashboards.*)', flows: ['G2'], slot: 'main#dashboards', files: { change: ['packages/client/client-ui-goals-dashboards/src/DashboardsPage.tsx'], add: [] }, remotes: ['dashboardPage.list', 'dashboardPage.create'], status: 'live', notes: 'Dashboard list with summary and card counts; create in a dialog.' } })
registerScreen({ id: 'dashboards.new', route: ROUTES.dashboards + '/new', area: 'insight', title: 'dash.new', component: Dashboards, hidden: true,
  meta: { package: pkg, i18nNs: 'client-ui-goals-dashboards (dashboards.*)', flows: ['G2'], slot: 'dialog', files: { change: [], add: [] }, remotes: ['dashboardPage.create'], status: 'live', notes: 'Create dialog.' } })
registerScreen({ id: 'dashboards.detail', route: ROUTES.dashboards + '/:id', sampleRoute: ROUTES.dashboards + '/db-1', area: 'insight', title: 'dash.title', component: Dashboards,
  meta: { package: pkg, i18nNs: 'client-ui-goals-dashboards (dashboards.*)', flows: ['G2'], slot: 'main#dashboards', files: { change: ['packages/client/client-ui-goals-dashboards/src/DashboardPage.tsx'], add: ['packages/client/client-ui-goals-dashboards/src/DashCharts.tsx'] }, remotes: ['dashboardPage.get', 'dashboardPage.save', 'dashboardPage.rewriteSummary'], status: 'live',
    notes: 'Stat strip, charts, arrange mode, add card, rewrite summary, share, delete with undo.' } })

registerFlow({ id: 'G2', area: 'G', title: { en: 'Dashboards', zh: '仪表盘' }, steps: [
  { route: ROUTES.dashboards, caption: { en: 'Every dashboard with its summary.', zh: '所有仪表盘及其摘要。' } },
  { route: ROUTES.dashboards + '/db-1', caption: { en: 'Stat strip on top, charts below. Arrange, add cards, rewrite the summary or share.', zh: '顶部是指标条，下面是图表。可排列、添加卡片、重写摘要或共享。' } },
] })
