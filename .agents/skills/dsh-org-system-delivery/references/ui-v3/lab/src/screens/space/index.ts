/**
 * Space & Files area:
 * - Space strictly manages documents & databases (Notion-style; orphan `/space/pages`, `/space/databases`, `/space/members` removed).
 * - Files (`/files`) renders the right-side multi-tab / split-pane editor, preview & save workbench paired with the Sidebar directory tree.
 */
import { createElement } from 'react'
import { registerScreen, type ScreenMeta, type ScreenProps } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { ROUTES } from '../../app/routes.ts'
import { SpaceNew } from './SpaceNew.tsx'
import { AllSpaces, SpaceHome } from './SpaceHome.tsx'
import { SpaceSettings } from './SpaceSettings.tsx'
import { Join } from './Join.tsx'
import { PageEditor, TrashScreen } from './Pages.tsx'
import { DatabaseScreen } from './Databases.tsx'
import { FilesScreen } from './FilesScreen.tsx'
import './i18n.ts'

const P = 'packages/client/ui-space/src/client/'
const common = { package: 'ui-space', i18nNs: 'ui-space (locales.ts: space.*)' } as const
const meta = (m: Omit<ScreenMeta, 'package' | 'i18nNs'>): ScreenMeta => ({ ...common, ...m })
const SettingsDanger = (p: ScreenProps) => createElement(SpaceSettings, { ...p, query: new URLSearchParams('tab=danger') })

registerScreen({ id: 'space.new', route: ROUTES.newSpace, area: 'space', title: 'space.new.title', component: SpaceNew, hidden: true, meta: meta({
  flows: ['B1'], slot: 'main#space', files: { change: [P + 'SpaceCreationWizard.tsx'], add: [] }, remotes: ['space.createSpace'], status: 'live',
  notes: 'Create Space wizard.' }) })
registerScreen({ id: 'space.home', route: '/space', area: 'space', title: 'space.home.title', component: SpaceHome, meta: meta({
  flows: ['B2'], slot: 'main#space', files: { change: [P + 'SpacePage.tsx', P + 'SpaceNavigation.tsx'], add: [P + 'SpaceHome.tsx'] }, remotes: ['space.snapshot', 'space.listSpaces'], status: 'live',
  notes: 'Notion-style Space overview: unified documents & databases without channels, agents, or orphan list pages.' }) })
registerScreen({ id: 'files.workbench', route: ROUTES.files, area: 'space', title: 'conv.tab.files', component: FilesScreen, meta: meta({
  flows: ['B2'], slot: 'main#files', files: { change: ['packages/client/ui-sidebar-files/src/client/SpaceFiles.tsx'], add: [P + 'FilesWorkbench.tsx'] }, remotes: ['space.mounts', 'fs.readDir', 'fs.readFile', 'fs.writeFile'], status: 'live',
  notes: 'Multi-window / multi-tab file editor, live preview, split view, and save paired directly with the inline Sidebar directory tree.' }) })
registerScreen({ id: 'space.all', route: '/space/all', area: 'space', title: 'space.all.title', component: AllSpaces, hidden: true, meta: meta({
  flows: ['B2'], slot: 'main#space', files: { change: [], add: [P + 'SpaceList.tsx'] }, remotes: ['space.listSpaces', 'space.setArchived'], status: 'live', notes: 'Browse, switch, create, and restore archived Spaces.' }) })
registerScreen({ id: 'space.settings', route: '/space/settings', area: 'space', title: 'space.settings.title', component: SpaceSettings, hidden: true, meta: meta({
  flows: ['B3'], slot: 'main#space', files: { change: [P + 'SpaceSettings.tsx'], add: [] }, remotes: ['space.renameSpace', 'space.setArchived', 'space.updateSettings', 'space.attachMount', 'space.detachMount'], status: 'live',
  notes: 'Space identity and mounted folders settings.' }) })
registerScreen({ id: 'space.settings-delete', route: '/space/settings/delete', area: 'space', title: 'space.delete.title', component: SettingsDanger, hidden: true, meta: meta({
  flows: ['B3'], slot: 'main#space', files: { change: [P + 'SpaceSettings.tsx'], add: [] }, remotes: ['space.deleteSpace'], status: 'live', notes: 'Delete Space.' }) })
registerScreen({ id: 'space.join', route: '/space/join', area: 'space', title: 'space.join.title', component: Join, chrome: 'none', hidden: true, meta: meta({
  flows: ['B1'], slot: 'window#sign-in', files: { change: [], add: [P + 'SpaceInviteeSignIn.tsx'] }, remotes: ['space.login'], status: 'live', notes: 'Invitee sign-in.' }) })
registerScreen({ id: 'space.page', route: '/space/page/:id', sampleRoute: '/space/page/pg-launch', area: 'space', title: 'space.pages.title', component: PageEditor, meta: meta({
  flows: ['B5'], slot: 'main#space', files: { change: [P + 'SpaceDocumentEditor.tsx', P + 'SpaceDocumentBlocks.tsx'], add: [] },
  remotes: ['space.editBlocks', 'space.addComment', 'space.resolveComment', 'space.pageRevisions', 'space.trashPage'], status: 'live',
  notes: 'Document block editor.' }) })
registerScreen({ id: 'space.trash', route: '/space/trash', area: 'space', title: 'space.trash.title', component: TrashScreen, hidden: true, meta: meta({
  flows: ['B5'], slot: 'main#space', files: { change: [P + 'SpacePage.tsx'], add: [] }, remotes: ['space.untrashPage', 'space.deletePage', 'space.sweepTrash'], status: 'live', notes: 'Space trash.' }) })
registerScreen({ id: 'space.db', route: '/space/db/:id', sampleRoute: '/space/db/db-roadmap', area: 'space', title: 'space.db.title', component: DatabaseScreen, meta: meta({
  flows: ['B6'], slot: 'main#space', files: { change: [P + 'SpaceDatabaseView.tsx'], add: [] },
  remotes: ['space.addProperty', 'space.saveView', 'space.dataQuery', 'space.submitForm', 'space.updatePage'], status: 'live', notes: 'Database multi-view screen.' }) })

registerFlow({ id: 'B2', area: 'B', title: { en: 'Space & Files', zh: 'Space 与文件' }, steps: [
  { route: '/space', caption: { en: 'Space overview: unified documents and databases.', zh: 'Space 概览：统一管理文档与多维表。' } },
  { route: '/space/page/pg-launch', caption: { en: 'Edit document blocks directly.', zh: '直接编辑文档块。' } },
  { route: '/space/db/db-roadmap', caption: { en: 'Database views inside Space.', zh: 'Space 内的多维表视图。' } },
  { route: '/files?open=README.md', caption: { en: 'Multi-window file editor & preview driven by the Sidebar tree.', zh: '由侧栏目录树直接打开的多窗口文件编辑与预览工作台。' } },
] })
