/** Plugins area (H2): market browse and search, plugin detail, install from source with approval and progress, enable, configure, remove with undo. */
import { registerScreen, type ScreenMeta } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { ROUTES } from '../../app/routes.ts'
import { PluginsScreen } from './PluginsScreen.tsx'
import './i18n.ts'

const P = 'packages/client/'
const common: Pick<ScreenMeta, 'flows' | 'package' | 'i18nNs'> = { flows: ['H2'], package: 'ui-plugin-manager', i18nNs: 'ui-plugin-manager / ui-plugin-market (locales.ts: plug.*)' }
registerScreen({ id: 'plugins.market', route: ROUTES.plugins, area: 'system', title: 'plug.title', component: PluginsScreen, meta: { ...common, slot: 'main#plugins', files: { change: [P + 'ui-plugin-manager/src/PluginManagerPage.tsx', P + 'ui-plugin-market/src/DiscoverSection.tsx'], add: [] }, remotes: ['pluginMarket.search', 'pluginManager.setBundleEnabled', 'pluginInventory.list'], status: 'live', notes: 'Discover and Installed tabs, category filter, search (disabled with a reason when the Host lacks pluginMarket.search), enable switch per row, one-click install.' } })
registerScreen({ id: 'plugins.detail', route: ROUTES.plugins + '/:id', sampleRoute: ROUTES.plugins + '/pl-github', area: 'system', title: 'plug.title.detail', component: PluginsScreen, meta: { ...common, slot: 'main#plugins', files: { change: [P + 'ui-plugin-manager/src/PluginManagerPage.tsx'], add: [P + 'ui-plugin-manager/src/PluginDetailSheet.tsx'] }, remotes: ['pluginManager.setBundleEnabled', 'pluginManager.removeBundle', 'pluginManager.configure', 'settings.describe'], status: 'ui-gap', notes: 'Detail sheet: about, permissions, configure form (autosave), details, remove with 8 second undo. Market detail with permissions is designed here; today the page only lists bundles.' } })
registerScreen({ id: 'plugins.install', route: ROUTES.plugins + '/install', area: 'system', title: 'plug.title.install', component: PluginsScreen, meta: { ...common, slot: 'main#plugins', files: { change: [P + 'ui-plugin-manager/src/InstallDialog.tsx'], add: [] }, remotes: ['pluginManager.resolve', 'pluginManager.install', 'pluginRegistryProbe.fastest'], status: 'live', notes: 'Install dialog: source (package, git, tarball, path), approval with permissions and an unsigned warning, progress steps, done or failed with retry. Spec containing "notfound" or "fail" exercises the errors.' } })

registerFlow({ id: 'H2', area: 'H', title: { en: 'Plugins', zh: '插件' }, steps: [
  { route: ROUTES.plugins, caption: { en: 'Browse and search the market. Category chips filter; installed plugins show a switch.', zh: '浏览并搜索市场。分类筛选，已安装的插件带有开关。' } },
  { route: ROUTES.plugins + '/pl-figma', caption: { en: 'Open a plugin: what it does, the permissions it asks for, then Install.', zh: '打开插件：它做什么、要哪些权限，然后安装。' } },
  { route: ROUTES.plugins + '/install', caption: { en: 'Install from a package, git, tarball or local path. Enter a source and Continue.', zh: '从包、Git、压缩包或本地路径安装。输入来源并继续。' } },
  { route: ROUTES.plugins + '/pl-github', caption: { en: 'An installed plugin: enable or disable, configure it, or remove it (with undo).', zh: '已安装的插件：启用或停用、配置，或移除（可撤销）。' } },
  { route: ROUTES.plugins + '?tab=installed', caption: { en: 'The Installed tab lists what you have.', zh: '“已安装”标签列出你已有的插件。' } },
] })
