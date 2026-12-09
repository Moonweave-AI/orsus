/** Screen & Flow registration for the redesigned Memory Workspace (`/memory`). */
import './i18n.ts'
import { registerScreen } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { ROUTES } from '../../app/routes.ts'
import { MemoryWorkspace } from './components/MemoryWorkspace.tsx'

const META = {
  package: 'experimental/client-ui-knowledge',
  slot: 'main#memory',
  i18nNs: 'client-ui-knowledge (memory.*)',
  status: 'live' as const,
  flows: ['M1'],
  files: {
    change: [
      'packages/experimental/client-ui-knowledge/src/client/MemoryExplorer.tsx',
      'packages/experimental/client-ui-knowledge/src/client/MemoryGraphView.tsx',
      'packages/experimental/client-ui-knowledge/src/client/MemoryExplorer.module.css',
      'packages/experimental/client-ui-knowledge/src/client/locales.ts',
    ],
    add: [
      'packages/experimental/client-ui-knowledge/src/client/graph/ForceSimulation.ts',
      'packages/experimental/client-ui-knowledge/src/client/graph/SemanticZoomManager.ts',
      'packages/experimental/client-ui-knowledge/src/client/graph/LabelLayoutEngine.ts',
    ],
  },
  remotes: [
    'knowledgePage.listMemories',
    'knowledgePage.createMemory',
    'knowledgePage.updateMemory',
    'knowledgePage.pinMemory',
    'knowledgePage.pauseMemory',
    'knowledgePage.forgetMemory',
    'knowledgePage.resolveGovernance',
    'knowledgePage.consolidate',
  ],
  notes: 'Workspace + Contextual Inspector redesign: Linear/Raycast List, Barnes-Hut Force Graph (Global/Local only), space-aware Semantic Zoom & vis-labels collision deconfliction, unified Lucide icon set, and contextual Node/Edge/Community/Multi-select Inspector.',
}

registerScreen({
  id: 'memory.workspace',
  route: ROUTES.memory,
  area: 'personal',
  title: 'memory.title',
  component: MemoryWorkspace,
  meta: META,
})

registerScreen({
  id: 'memory.item',
  route: ROUTES.memory + '/item/:id',
  area: 'personal',
  title: 'memory.title',
  component: MemoryWorkspace,
  hidden: true,
  meta: META,
})

registerFlow({
  id: 'M1',
  area: 'personal',
  title: { en: 'Explore Memory Workspace & Semantic Graph', zh: '探索记忆空间与语义缩放图谱' },
  steps: [
    {
      route: '/memory?view=graph',
      caption: {
        en: 'Calm monochrome Global Force Graph with organic community layout, zero-overlap space-aware labels, and Inspector collapsed by default to maximize canvas space.',
        zh: '克制黑白灰全局力导向图谱：自然社区聚类、空间感知无重叠标签，默认关闭详情侧栏最大化画布空间。',
      },
    },
    {
      route: '/memory?view=graph&select=mem:mem-mm-design',
      caption: {
        en: 'Select any node or edge to slide open the contextual 320px Inspector with inline editing, aligned properties, connections, traceable sources, and collapsed advanced fields.',
        zh: '点击任意节点或关系边展开 320px 上下文详情侧栏：内联编辑、整齐属性行、关联对象、可追溯来源与默认折叠的高级属性。',
      },
    },
    {
      route: '/memory?view=list',
      caption: {
        en: 'Switch seamlessly to the Linear/Raycast List view sharing identical search, filters, and selection state.',
        zh: '无缝切换至 Linear/Raycast 列表视图，与图谱共享完全一致的检索、筛选与选中状态。',
      },
    },
  ],
})
