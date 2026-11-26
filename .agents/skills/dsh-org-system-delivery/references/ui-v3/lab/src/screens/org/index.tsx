/**
 * Unified Org & Agents screen registration (`/org`).
 * Legacy disconnected `/members*` and `/workforce*` pages are completely removed so `/org` is the sole window.
 */
import { registerScreen, type ScreenMeta, type ScreenProps } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { useRoute } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { OrgScreen } from '../../domain/client-ui-org/OrgChart.tsx'
import '../../domain/client-ui-org/i18n.ts'
import '../../domain/client-ui-org/i18nV4.ts'

function OrgRoute({ params, query }: ScreenProps) { return <OrgScreen path={useRoute().path} params={params} query={query} /> }

const P = 'packages/experimental/client-ui-org/src'
const common: Pick<ScreenMeta, 'package' | 'i18nNs'> = { package: 'client-ui-org', i18nNs: 'client-ui-org (chart/locales.ts: org.*)' }

registerScreen({
  id: 'org.chart',
  route: ROUTES.org,
  area: 'org',
  title: 'org.chart.title',
  component: OrgRoute,
  meta: {
    ...common,
    flows: ['E1'],
    slot: 'main#org-chart',
    files: {
      change: [`${P}/chart/OrgChart.tsx`, `${P}/chart/OrgChart.module.css`, `${P}/chart/model.ts`],
      add: [`${P}/chart/OrgForceGraph.tsx`, `${P}/chart/CircleSheet.tsx`, `${P}/chart/RoleSheet.tsx`],
    },
    remotes: ['orgChart/getChart', 'orgChart/createCircle', 'orgChart/createRole', 'orgChart/assign', 'workforcePage/listMembers', 'workforcePage/listResidents'],
    status: 'live',
    notes: 'Sole unified Organization & Agents hub with Neo4j force-directed graph (including standalone agents & vacant roles), unified roster tab, and in-place drawers.',
  },
})

registerFlow({
  id: 'E1',
  area: 'E',
  title: { en: 'Organization & Agents', zh: '组织与智能体' },
  steps: [
    {
      route: ROUTES.org,
      caption: {
        en: 'Neo4j force-directed graph displaying teams, filled & vacant roles, standalone & assigned agents, and members.',
        zh: 'Neo4j 力导向图完整展示团队、在岗与空缺岗位、独立与已分配智能体以及全部成员，点击节点在右侧抽屉原位管理。',
      },
    },
  ],
})
