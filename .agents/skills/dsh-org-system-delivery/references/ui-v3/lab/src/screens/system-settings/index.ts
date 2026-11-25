/**
 * System settings area: H1 Settings (general, account and usage, models, built-in plugins, agent presets, shortcuts)
 * and H5 desktop chrome (update, mandatory update, quit confirmation, offline indicator).
 */
import { registerScreen, type ScreenMeta } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { closePalette, openPalette } from '../../app/chrome.ts'
import { SettingsScreen } from './SettingsScreen.tsx'
import { DesktopChromeScreen, MandatoryChromeScreen } from './DesktopChrome.tsx'
import './i18n.ts'
import './chrome-i18n.ts'

const base = 'packages/client/'
const S = (pkg: string, files: string[], extra: Pick<ScreenMeta, 'remotes' | 'status' | 'notes'> & { flows?: string[]; add?: string[] }): [ScreenMeta['package'], ScreenMeta] => [pkg, { flows: extra.flows ?? ['H1'], package: pkg, slot: 'main#settings', files: { change: files.map((f) => base + f), add: extra.add ?? [] }, remotes: extra.remotes, status: extra.status, i18nNs: `${pkg} (locales.ts)`, ...(extra.notes ? { notes: extra.notes } : {}) }]
const reg = (id: string, route: string, title: string, pkg: string, files: string[], extra: Parameters<typeof S>[2], sample?: string): void => {
  const [, meta] = S(pkg, files, extra)
  registerScreen({ id, route, area: 'system', title, component: SettingsScreen, meta, ...(sample ? { sampleRoute: sample } : {}) })
}
reg('settings.general', '/settings', 'settings.title.general', 'ui-settings-general', ['ui-settings-general/src/SettingsRoot.tsx', 'ui-settings-general/src/GeneralSection.tsx', 'ui-theme/src/AppearanceRow.tsx', 'ui-theme/src/FontSizeRow.tsx', 'ui-permission-presets/src/PermissionRow.tsx'], { add: ['packages/client/ui-primitives/src/SettingsFrame.tsx (P37 group + rows + saved mark)'], remotes: ['settings.update', 'settings.openSettingsDocument', 'desktop.checkForUpdates'], status: 'live', notes: 'Frame with sticky sub-nav. Theme, accent, density, language apply instantly; field saves show an inline Saved mark. Full access shows a danger warning. Version row opens the update dialog (H5).' })
reg('settings.general.section', '/settings/general', 'settings.title.general', 'ui-settings-general', [], { remotes: ['settings.update'], status: 'live' })
reg('settings.appearance', '/settings/appearance', 'settings.title.general', 'ui-theme', ['ui-theme/src/AppearanceRow.tsx', 'ui-theme/src/FontSizeRow.tsx'], { remotes: ['settings.update'], status: 'live', notes: 'Native Appearance section: theme, accent, density, text and language.' })
reg('settings.autonomy', '/settings/autonomy', 'settings.title.general', 'ui-permission-profile', ['ui-permission-profile/src/AutonomySection.tsx'], { remotes: ['settings.update'], status: 'live', notes: 'Native Autonomy section: default permission and notifications.' })
reg('settings.privacy', '/settings/privacy', 'settings.title.general', 'ui-settings-general', ['ui-settings-general/src/client/PrivacySection.tsx'], { remotes: ['settings.update'], status: 'live', notes: 'Native Privacy section implemented with telemetry and local workspace indexing switches.' })
reg('settings.account', '/settings/account', 'settings.title.account', 'ui-settings-account', ['ui-settings-account/src/AccountSection.tsx', 'ui-settings-account/src/UsageBoard.tsx', 'ui-settings-account/src/ProfileHome.tsx', 'ui-settings-account/src/SignOutDialog.tsx', 'ui-settings-account/src/AccountQuotaNotice.tsx'], { flows: ['A5', 'A6'], remotes: ['account.getProfile', 'account.getBalance', 'account.usageReport', 'account.ackBonusNotified', 'account.updateLocalProfile', 'account.signOut'], status: 'live', notes: 'Profile (inline rename), bonus notice, quota notice at 80% and 100%, balance, 7/30 day usage board, sign out with confirmation. Signed-out state links to sign in.' })
reg('settings.models', '/settings/models', 'settings.title.models', 'ui-settings-models', ['ui-settings-models/src/ModelsSection.tsx', 'ui-settings-models/src/ProviderEditor.tsx', 'ui-settings-models/src/ApiKeyInput.tsx', 'ui-settings-models/src/ModelListEditor.tsx', 'ui-settings-models/src/ModelRow.tsx'], { remotes: ['settings.update', 'settings.describe'], status: 'live', notes: 'Provider list with default model, add/edit sheet (preset, base URL, key with show/hide and stored-key tail, test connection, model list with on/off), remove with undo, revision conflict.' })
reg('settings.plugins', '/settings/plugins', 'settings.title.plugins', 'ui-settings-plugins', ['ui-settings-plugins/src/BuiltinPluginsSection.tsx', 'ui-settings-shell/src/ShellCard.tsx', 'ui-settings-agent-loop/src/AgentLoopCard.tsx', 'ui-settings-subagent/src/SubagentCard.tsx', 'ui-settings-web-search/src/WebSearchCard.tsx', 'ui-settings-cantilune-tools/src/NativeToolCard.tsx'], { remotes: ['settings.update', 'settings.describe'], status: 'live', notes: 'Tabs: shell, agent loop, subagent, web search, tools. One schema-driven form with autosave, range validation and a danger notice when the sandbox is off.' })
reg('settings.presets', '/settings/presets', 'settings.title.presets', 'ui-agent-preset', ['ui-agent-preset/src/AgentPresetSection.tsx'], { remotes: ['settings.update'], status: 'live', notes: 'Preset list with default, duplicate, edit sheet, delete with undo. Built-ins are read only.' })
reg('settings.shortcuts', '/settings/shortcuts', 'settings.title.shortcuts', 'ui-shortcuts', ['ui-shortcuts/src/Editor.tsx', 'ui-shortcuts/src/Reference.tsx'], { flows: ['H1'], remotes: ['settings.update'], status: 'live', notes: 'Search, record a binding (modifier chords, F-keys, two-key sequences), conflict with replace or cancel, per-row reset, restore all with confirm.' })

const chromeMeta = (notes: string, status: ScreenMeta['status'] = 'live'): ScreenMeta => ({ flows: ['H5'], package: 'apps/desktop', slot: 'desktop window chrome', files: { change: ['apps/desktop/renderer/update-dialog.*', 'apps/desktop/renderer/mandatory-update.*', 'apps/desktop/src/quit-confirmation.ts', 'packages/client/ui-settings-general/src/DesktopUpdateIndicator.tsx', 'packages/client/ui-layout/src/ConnectionIndicator.tsx'], add: [] }, remotes: ['desktop.checkForUpdates'], status, i18nNs: 'apps/desktop (chrome.*)', notes })
registerScreen({ id: 'chrome.update', route: '/system/chrome/:mode', sampleRoute: '/system/chrome/update', area: 'system', title: 'chrome.title.update', component: DesktopChromeScreen, meta: chromeMeta('Update available dialog with release notes, download progress, restart; opened from Settings, General. :mode = update | quit | offline | mandatory.') })
registerScreen({ id: 'chrome.mandatory', route: '/system/chrome/mandatory', area: 'system', title: 'chrome.title.mandatory', component: MandatoryChromeScreen, chrome: 'none', meta: chromeMeta('Mandatory-update window: cannot be dismissed; only Update or Quit.') })
registerScreen({ id: 'chrome.quit', route: '/system/chrome/quit', area: 'system', title: 'chrome.title.quit', component: DesktopChromeScreen, meta: chromeMeta('Quit confirmation lists running agents and kept drafts; offers keep running in the tray.') })
registerScreen({ id: 'chrome.offline', route: '/system/chrome/offline', area: 'system', title: 'chrome.title.offline', component: DesktopChromeScreen, meta: chromeMeta('Connection indicator: offline, reconnecting, online. The banner over the panel is the shell OfflineBar.') })

registerFlow({ id: 'H1', area: 'H', title: { en: 'Settings', zh: '设置' }, steps: [
  { route: '/settings/general', caption: { en: 'General: theme, accent, density, text and language apply instantly. Saved appears inline.', zh: '通用：主题、强调色、密度、文字与语言即时生效，保存状态就地显示。' } },
  { route: '/settings/account', caption: { en: 'Account: profile, balance, usage board and sign out.', zh: '账号：资料、余额、用量面板与退出登录。' } },
  { route: '/settings/models', caption: { en: 'Models: providers with a default model. Add a provider, test its key, choose models.', zh: '模型：服务商与默认模型。添加服务商、测试密钥、选择模型。' } },
  { route: '/settings/plugins?tab=shell', caption: { en: 'Built-in plugins: shell, agent loop, subagent, web search and tools.', zh: '内置插件：终端、Agent 循环、子智能体、网页搜索与工具。' } },
  { route: '/settings/presets', caption: { en: 'Agent presets: built-ins are read only; duplicate one to change it.', zh: '智能体预设：内置预设只读，复制后再修改。' } },
  { route: '/settings/shortcuts', caption: { en: 'Shortcuts: press Record and a key combination. A clash asks before replacing.', zh: '快捷键：点击“录制”并按下组合键。冲突时会先询问再替换。' } },
] })
registerFlow({ id: 'A6', area: 'A', title: { en: 'Account and usage', zh: '账号与用量' }, steps: [
  { route: '/settings/account', caption: { en: 'Account: profile, balance, bonus notice and quota notices at 80% and 100%.', zh: '账号：资料、余额、赠送额度提示，以及 80% 与 100% 的额度提醒。' }, setup: (a) => { a.dev.resetDemo() } },
  { route: '/settings/account', caption: { en: 'Usage board: switch between 7 and 30 days; the chart reloads and shows an empty state when there is no usage.', zh: '用量面板：在 7 天与 30 天之间切换，图表重新加载；没有用量时显示空状态。' } },
] })
registerFlow({ id: 'H3', area: 'H', title: { en: 'Command palette', zh: '命令面板' }, steps: [
  { route: '/home', caption: { en: 'Press ⌘K or the Search row: jump to a screen, create, search or ask. Arrow keys move, Enter opens, Esc closes.', zh: '按 ⌘K 或点击“搜索”行：跳转、新建、搜索或提问。方向键移动，回车打开，Esc 关闭。' }, setup: () => { openPalette('all') } },
  { route: '/home', caption: { en: 'Ask tab: answers cite Space pages; save the answer as a page or a task.', zh: '“提问”标签：回答会引用 Space 页面，可保存为页面或任务。' }, setup: () => { openPalette('ask') } },
  { route: '/work/new?into=p-inbox', caption: { en: 'New task from the palette opens the composer with the Inbox project selected.', zh: '从面板新建任务会打开新建窗口，并默认选中“收集箱”项目。' }, setup: () => { closePalette() } },
] })
registerFlow({ id: 'H5', area: 'H', title: { en: 'Desktop chrome', zh: '桌面端窗口状态' }, steps: [
  { route: '/system/chrome/update', caption: { en: 'Update available: notes, download progress, restart.', zh: '有可用更新：更新内容、下载进度、重启。' }, setup: (a) => { a.desktop.setUpdate({ state: 'available', pct: 0 }) } },
  { route: '/system/chrome/mandatory', caption: { en: 'Mandatory update: no way to dismiss it.', zh: '强制更新：无法关闭，只能更新或退出。' } },
  { route: '/system/chrome/quit', caption: { en: 'Quit confirmation: running agents and drafts are listed.', zh: '退出确认：列出运行中的智能体和草稿。' } },
  { route: '/system/chrome/offline', caption: { en: 'Offline indicator: go offline and back.', zh: '离线指示：切换离线再恢复。' } },
] })
