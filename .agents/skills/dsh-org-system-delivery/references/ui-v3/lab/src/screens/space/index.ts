/**
 * Space area (flows B1-B6): create wizard, Spaces browser and home, settings, members, pages with the block editor,
 * trash, databases with saved views. Screens that share a component register separate routes so overlays keep the list mounted.
 */
import { createElement } from 'react'
import { registerScreen, type ScreenMeta, type ScreenProps } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { ROUTES } from '../../app/routes.ts'
import { SpaceNew } from './SpaceNew.tsx'
import { AllSpaces, SpaceHome } from './SpaceHome.tsx'
import { SpaceSettings } from './SpaceSettings.tsx'
import { Members } from './Members.tsx'
import { Join } from './Join.tsx'
import { PageEditor, PagesList, TrashScreen } from './Pages.tsx'
import { DatabaseList, DatabaseScreen } from './Databases.tsx'
import { FilesScreen } from './FilesScreen.tsx'
import { lastInvite } from './model.ts'
import './i18n.ts'

const P = 'packages/client/ui-space/src/client/'
const common = { package: 'ui-space', i18nNs: 'ui-space (locales.ts: space.*)' } as const
const meta = (m: Omit<ScreenMeta, 'package' | 'i18nNs'>): ScreenMeta => ({ ...common, ...m })
const SettingsDanger = (p: ScreenProps) => createElement(SpaceSettings, { ...p, query: new URLSearchParams('tab=danger') })

registerScreen({ id: 'space.new', route: ROUTES.newSpace, area: 'space', title: 'space.new.title', component: SpaceNew, meta: meta({
  flows: ['B1'], slot: 'main#space', files: { change: [P + 'SpaceCreationWizard.tsx', 'packages/client/ui-sidebar/src (SpaceSwitcher: Create Space entry)', 'packages/client/ui-space/src/locales.ts'], add: [] }, remotes: ['space.createSpace'], status: 'live',
  notes: 'Three steps (name, icon and accent; purpose; confirm) then next steps: invite, link folder, hire agent, settings. `?first=1` or no Space shows the first-run copy without Cancel.' }) })
registerScreen({ id: 'space.home', route: '/space', area: 'space', title: 'space.home.title', component: SpaceHome, meta: meta({
  flows: ['B2'], slot: 'main#space', files: { change: [P + 'SpacePage.tsx', P + 'SpaceNavigation.tsx', 'packages/client/ui-sidebar/src (Space tree)'], add: [P + 'SpaceHome.tsx'] }, remotes: ['space.snapshot', 'space.listSpaces'], status: 'live',
  notes: 'Pages, databases, mounted folders and recent edits of the current Space.' }) })
registerScreen({ id: 'space.files', route: '/space/files', area: 'space', title: 'conv.tab.files', component: FilesScreen, meta: meta({
  flows: ['B2', 'H4'], slot: 'main#space', files: { change: ['packages/client/ui-sidebar-files/src/client/FilesBody.tsx', 'packages/client/ui-sidebar-documentpreview/src/client/TextPreview.tsx'], add: [P + 'SpaceFiles.tsx'] }, remotes: ['space.mounts', 'fs.readDir', 'fs.readFile'], status: 'live',
  notes: 'Mounted folders & all-type file preview (Markdown, Code, Excel/CSV, Office DOCX, PDF, HTML, Image, Text/Log) reusing native ui-sidebar-files & ui-sidebar-documentpreview.' }) })
registerScreen({ id: 'space.all', route: '/space/all', area: 'space', title: 'space.all.title', component: AllSpaces, meta: meta({
  flows: ['B2', 'B3'], slot: 'main#space', files: { change: ['packages/client/ui-sidebar/src (SpaceSwitcher: Browse Spaces entry)'], add: [P + 'SpaceList.tsx'] }, remotes: ['space.listSpaces', 'space.setArchived'], status: 'live', notes: 'Browse, switch, create, and restore archived Spaces.' }) })
registerScreen({ id: 'space.settings', route: '/space/settings', area: 'space', title: 'space.settings.title', component: SpaceSettings, meta: meta({
  flows: ['B3'], slot: 'main#space', files: { change: [P + 'SpaceSettings.tsx'], add: [] }, remotes: ['space.renameSpace', 'space.setArchived', 'space.updateSettings', 'space.attachMount', 'space.detachMount'], status: 'live',
  notes: 'Backed by space.renameSpace, space.setArchived, space.updateSettings, space.attachMount, and space.detachMount Host Remotes.' }) })
registerScreen({ id: 'space.settings-delete', route: '/space/settings/delete', area: 'space', title: 'space.delete.title', component: SettingsDanger, meta: meta({
  flows: ['B3'], slot: 'main#space', files: { change: ['packages/api/space-controller/src/index.ts', P + 'SpaceSettings.tsx'], add: [] }, remotes: ['space.deleteSpace'], status: 'live', notes: 'Backed by space.deleteSpace Host Remote (archives space and sweeps trash).' }) })
registerScreen({ id: 'space.members', route: '/space/members', area: 'space', title: 'space.members.title', component: Members, meta: meta({
  flows: ['B4'], slot: 'main#space', files: { change: [P + 'SpaceMembers.tsx'], add: [] }, remotes: ['space.inviteMember', 'space.setRole', 'space.setDisplayName', 'space.resetPassword', 'space.removeMember'], status: 'live',
  notes: 'Backed by space.inviteMember, space.setRole, space.setDisplayName, space.resetPassword, and space.removeMember Host Remotes.' }) })
registerScreen({ id: 'space.join', route: '/space/join', area: 'space', title: 'space.join.title', component: Join, chrome: 'none', meta: meta({
  flows: ['B4'], slot: 'window#sign-in', files: { change: [], add: [P + 'SpaceInviteeSignIn.tsx'] }, remotes: ['space.login'], status: 'live', notes: 'Invitee first sign-in: temporary password, then a new password, then the Space.' }) })
registerScreen({ id: 'space.pages', route: '/space/pages', area: 'space', title: 'space.pages.title', component: PagesList, meta: meta({
  flows: ['B5'], slot: 'main#space', files: { change: [P + 'SpacePage.tsx'], add: [P + 'SpacePageList.tsx'] }, remotes: ['space.createPage'], status: 'live', notes: 'New page offers blank, meeting notes and plan templates.' }) })
registerScreen({ id: 'space.page', route: '/space/page/:id', sampleRoute: '/space/page/pg-launch', area: 'space', title: 'space.pages.title', component: PageEditor, meta: meta({
  flows: ['B5'], slot: 'main#space', files: { change: [P + 'SpaceDocumentEditor.tsx', P + 'SpaceDocumentBlocks.tsx', P + 'SpaceComments.tsx', P + 'SpaceRevisionHistory.tsx', P + 'SpacePageAttributes.tsx'], add: [] },
  remotes: ['space.editBlocks', 'space.addComment', 'space.editComment', 'space.resolveComment', 'space.deleteComment', 'space.pageRevisions', 'space.pageRevision', 'space.trashPage'], status: 'live',
  notes: 'Backed by space.editBlocks, space.addComment, space.resolveComment, space.pageRevisions, space.pageRevision, and space.trashPage Host Remotes.' }) })
registerScreen({ id: 'space.trash', route: '/space/trash', area: 'space', title: 'space.trash.title', component: TrashScreen, meta: meta({
  flows: ['B5'], slot: 'main#space', files: { change: [P + 'SpacePage.tsx'], add: [] }, remotes: ['space.untrashPage', 'space.deletePage', 'space.sweepTrash'], status: 'live', notes: 'Backed by space.untrashPage, space.deletePage, and space.sweepTrash Host Remotes.' }) })
registerScreen({ id: 'space.databases', route: '/space/databases', area: 'space', title: 'space.db.title', component: DatabaseList, meta: meta({
  flows: ['B6'], slot: 'main#space', files: { change: [P + 'SpaceDatabaseView.tsx', 'packages/client/client-ui-space-views/src'], add: [P + 'SpaceDatabaseList.tsx'] }, remotes: ['space.defineDatabase'], status: 'live', notes: 'Define a database with typed properties.' }) })
registerScreen({ id: 'space.db', route: '/space/db/:id', sampleRoute: '/space/db/db-roadmap', area: 'space', title: 'space.db.title', component: DatabaseScreen, meta: meta({
  flows: ['B6'], slot: 'main#space', files: { change: [P + 'SpaceDatabaseView.tsx', 'packages/client/client-ui-space-views/src'], add: [] },
  remotes: ['space.addProperty', 'space.savePropertyDefinition', 'space.removePropertyDefinition', 'space.saveView', 'space.dataQuery', 'space.submitForm', 'space.updatePage', 'space.deletePage'], status: 'live', notes: 'Backed by space.addProperty, space.saveView, space.dataQuery, space.submitForm, space.updatePage, and space.deletePage Host Remotes.' }) })

registerFlow({ id: 'B1', area: 'B', title: { en: 'Create a Space', zh: '创建 Space' }, steps: [
  { route: '/space/new', caption: { en: 'From the switcher, Create Space. Name it, choose an icon and accent colour.', zh: '在切换器中选择“创建 Space”。填写名称，选择图标和强调色。' } },
  { route: '/space/new?first=1', caption: { en: 'First run: the same wizard without Cancel, with welcoming copy.', zh: '首次使用：同一个向导，没有“取消”，文案更欢迎。' } },
  { route: '/space/new?done=1', caption: { en: 'After Create, the next steps: invite, link a folder, hire an agent, settings.', zh: '创建后出现下一步：邀请、关联文件夹、招聘智能体、设置。' } },
] })
registerFlow({ id: 'B2', area: 'B', title: { en: 'Switch and browse Spaces', zh: '切换与浏览 Space' }, steps: [
  { route: '/space/all', caption: { en: 'All Spaces: switch, search, open settings, restore archived ones.', zh: '全部 Space：切换、搜索、打开设置、恢复已归档的。' } },
  { route: '/space', caption: { en: 'Space home: pages, databases and recent edits.', zh: 'Space 首页：页面、数据库和最近动态。' } },
] })
registerFlow({ id: 'B3', area: 'B', title: { en: 'Space settings', zh: 'Space 设置' }, steps: [
  { route: '/space/settings', caption: { en: 'Rename, icon, accent and purpose save together. Archive sits below.', zh: '名称、图标、强调色和用途一起保存，归档在下方。' } },
  { route: '/space/settings?tab=folders', caption: { en: 'Linked folders: link, sync and unlink.', zh: '已关联文件夹：关联、同步、取消关联。' } },
  { route: '/space/settings/delete', caption: { en: 'Delete needs the Space name typed; undo stays for 8 seconds.', zh: '删除需要输入 Space 名称；8 秒内可撤销。' } },
] })
registerFlow({ id: 'B4', area: 'B', title: { en: 'Members and invites', zh: '成员与邀请' }, steps: [
  { route: '/space/members', caption: { en: 'Members: change a role inline; the row menu renames, resets the password or removes.', zh: '成员：直接改角色；行菜单可重命名、重置密码或移除。' } },
  { route: '/space/members?invite=1', caption: { en: 'Invite: name, email, role and a temporary password.', zh: '邀请：姓名、邮箱、角色和临时密码。' } },
  { route: '/space/join', caption: { en: 'The invitee signs in with the temporary password, then chooses their own.', zh: '受邀者用临时密码登录，再设置自己的密码。' },
    setup: async (a) => { if (!lastInvite.email) { try { await a.spaceExt.inviteMember({ name: 'Dana Lee', email: 'dana@moonloom.dev', role: 'member', password: 'moon-demo1' }) } catch (e) { void e /* already invited in an earlier run */ } lastInvite.email = 'dana@moonloom.dev'; lastInvite.password = 'moon-demo1' } } },
] })
registerFlow({ id: 'B5', area: 'B', title: { en: 'Pages and documents', zh: '页面与文档' }, steps: [
  { route: '/space/pages', caption: { en: 'Pages: New page offers templates.', zh: '页面：“新建页面”提供模板。' } },
  { route: '/space/page/pg-launch', caption: { en: 'Edit blocks: type / for the block menu; changes autosave.', zh: '编辑块：输入 / 打开块菜单，改动自动保存。' } },
  { route: '/space/page/pg-launch?panel=comments', caption: { en: 'Comment and resolve.', zh: '评论并标记为已解决。' } },
  { route: '/space/page/pg-launch?panel=share', caption: { en: 'Share: private, whole Space, or link.', zh: '分享：仅自己、整个 Space 或链接。' } },
  { route: '/space/page/pg-launch?panel=history', caption: { en: 'History shows what changed; restore the version before a change.', zh: '版本历史显示改了什么，可恢复到某次改动之前。' } },
  { route: '/space/trash', caption: { en: 'Trash: restore, hold to delete one forever, or empty it.', zh: '回收站：恢复、长按永久删除单个页面，或清空。' },
    setup: async (a) => { try { await a.space.trashPage('pg-ret') } catch (e) { void e /* already in the trash */ } } },
] })
registerFlow({ id: 'B6', area: 'B', title: { en: 'Databases and views', zh: '数据库与视图' }, steps: [
  { route: '/space/databases', caption: { en: 'Define a database with typed properties.', zh: '用带类型的属性定义数据库。' } },
  { route: '/space/db/db-roadmap', caption: { en: 'Table view: sort, filter, save the view; click a row to edit.', zh: '表格视图：排序、筛选并保存视图；点击行进行编辑。' } },
  { route: '/space/db/db-roadmap?view=v-board', caption: { en: 'Board grouped by status: drag a card, or Alt+Arrow.', zh: '按状态分组的看板：拖动卡片，或用 Alt+方向键。' } },
  { route: '/space/db/db-roadmap?view=v-cal', caption: { en: 'Calendar by target date.', zh: '按目标日期的日历。' } },
  { route: '/space/db/db-roadmap?view=v-time', caption: { en: 'Timeline.', zh: '时间线。' } },
  { route: '/space/db/db-roadmap?view=v-gal', caption: { en: 'Gallery.', zh: '图库。' } },
  { route: '/space/db/db-roadmap?view=v-form', caption: { en: 'Form view: submitting adds a row.', zh: '表单视图：提交会新增一行。' } },
] })
