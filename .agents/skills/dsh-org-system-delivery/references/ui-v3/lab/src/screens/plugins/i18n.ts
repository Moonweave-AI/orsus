import { defineDict } from '../../i18n/index.ts'

defineDict('plug', {
  title: 'Plugins', 'title.detail': 'Plugin', 'title.install': 'Install a plugin', subtitle: 'Add capabilities to agents. Plugins run with the permissions you approve.',
  'tab.discover': 'Discover', 'tab.installed': 'Installed', install: 'Install from source', search: 'Search plugins', searchMissing: 'Search needs a newer Host. Browsing still works.',
  'cat.all': 'All', 'cat.integrations': 'Integrations', 'cat.data': 'Data', 'cat.productivity': 'Productivity', 'cat.dev': 'Developer',
  downloads: '{n} installs', by: 'by {a}', v: 'v{v}', installedChip: 'Installed', enabled: 'Enabled', disabled: 'Disabled', installBtn: 'Install', open: 'Details',
  'empty.discover': 'Nothing matches', 'empty.discoverBody': 'Try a different word or clear the category.', clear: 'Clear filters', 'empty.installed': 'No plugins installed yet', 'empty.installedBody': 'Browse the market, or install one from a package, git, tarball or local path.', browse: 'Browse the market',
  'detail.about': 'About', 'detail.permissions': 'Permissions', 'detail.permissionsDesc': 'What this plugin may access.', 'detail.info': 'Details', 'detail.version': 'Version', 'detail.author': 'Publisher', 'detail.updated': 'Updated', 'detail.category': 'Category',
  'detail.configure': 'Configure', 'detail.configureEmpty': 'This plugin has no settings.', 'detail.configureNeedsInstall': 'Install the plugin to configure it.', 'detail.saved': 'Saved', 'detail.remove': 'Remove', 'detail.removeBody': 'Agents lose its tools. Settings are kept for 8 seconds in case you undo.', 'detail.removed': 'Removed {name}', 'detail.restored': 'Restored {name}',
  'detail.notFound': 'This plugin is not available', 'detail.notFoundBody': 'It may have been removed from the market.', 'detail.back': 'Back to plugins', 'detail.enableFailed': 'Could not change {name}',
  'perm.network': 'Network: {x}', 'perm.read': 'Reads: {x}', 'perm.write': 'Writes: {x}', 'perm.device': 'Device: {x}',
  'i.title': 'Install a plugin', 'i.sourceLabel': 'Source', 'i.package': 'Package', 'i.git': 'Git', 'i.tarball': 'Tarball', 'i.path': 'Local path',
  'i.ph.package': '@scope/cantilune-plugin-name', 'i.ph.git': 'https://github.com/owner/repo#v1.0.0', 'i.ph.tarball': 'https://example.com/plugin-1.0.0.tgz', 'i.ph.path': '~/code/my-plugin',
  'i.help.package0': 'Resolved from the registry.', 'i.help.package': 'Resolved from the registry. Fastest mirror: {m} ({ms} ms).', 'i.help.git': 'Cloned and built on this computer. Unsigned.', 'i.help.tarball': 'Downloaded and unpacked. Unsigned.', 'i.help.path': 'Linked from your disk. Unsigned.',
  'i.specLabel': 'Package, URL or path', 'i.specError': 'Enter a source to install from', 'i.resolve': 'Continue', 'i.resolving': 'Resolving…', 'i.cancel': 'Cancel',
  'i.err.spec_missing': 'Enter a source to install from', 'i.err.not_found': 'We could not find that source. Check the name or address.', 'i.err.offline': 'You are offline. Connect to install a plugin.', 'i.err.error': 'The Host could not resolve this source.', 'i.err.forbidden': 'Your role cannot install plugins.', 'i.err.missing': 'This Host cannot install plugins.',
  'i.approveTitle': 'Approve {name}', 'i.approveBody': '{name} {v} from {pub} wants these permissions.', 'i.unsigned': 'This source is not signed. Install it only if you trust where it came from.', 'i.trust': 'I trust this source', 'i.signed': 'Signed by the registry', 'i.size': '{n} KB', 'i.approve': 'Approve and install', 'i.back': 'Back',
  'i.progressTitle': 'Installing {name}', 'i.step.resolve': 'Resolve source', 'i.step.download': 'Download', 'i.step.verify': 'Verify', 'i.step.build': 'Build', 'i.step.activate': 'Activate',
  'i.doneTitle': '{name} is installed', 'i.doneBody': 'It is enabled and ready for agents to use.', 'i.openPlugin': 'Open plugin', 'i.close': 'Close',
  'i.failedTitle': 'Install failed', 'i.failedBody': 'The build step did not finish. Nothing was changed.', 'i.retry': 'Try again',
  conflictNote: 'Another window changed this plugin.',
}, {
  title: '插件', 'title.detail': '插件', 'title.install': '安装插件', subtitle: '为智能体添加能力。插件以你批准的权限运行。',
  'tab.discover': '发现', 'tab.installed': '已安装', install: '从来源安装', search: '搜索插件', searchMissing: '搜索需要更新的 Host，仍可浏览。',
  'cat.all': '全部', 'cat.integrations': '集成', 'cat.data': '数据', 'cat.productivity': '效率', 'cat.dev': '开发',
  downloads: '{n} 次安装', by: '作者 {a}', v: 'v{v}', installedChip: '已安装', enabled: '已启用', disabled: '已停用', installBtn: '安装', open: '详情',
  'empty.discover': '没有匹配的插件', 'empty.discoverBody': '换个词试试，或清除分类。', clear: '清除筛选', 'empty.installed': '还没有安装插件', 'empty.installedBody': '去市场逛逛，或从包、Git、压缩包、本地路径安装。', browse: '浏览市场',
  'detail.about': '简介', 'detail.permissions': '权限', 'detail.permissionsDesc': '此插件可以访问的内容。', 'detail.info': '详情', 'detail.version': '版本', 'detail.author': '发布者', 'detail.updated': '更新于', 'detail.category': '分类',
  'detail.configure': '配置', 'detail.configureEmpty': '此插件没有设置项。', 'detail.configureNeedsInstall': '安装插件后才能配置。', 'detail.saved': '已保存', 'detail.remove': '移除', 'detail.removeBody': '智能体将失去它的工具。8 秒内可撤销。', 'detail.removed': '已移除 {name}', 'detail.restored': '已恢复 {name}',
  'detail.notFound': '该插件不可用', 'detail.notFoundBody': '它可能已从市场下架。', 'detail.back': '返回插件', 'detail.enableFailed': '无法更改 {name}',
  'perm.network': '网络：{x}', 'perm.read': '读取：{x}', 'perm.write': '写入：{x}', 'perm.device': '设备：{x}',
  'i.title': '安装插件', 'i.sourceLabel': '来源', 'i.package': '包', 'i.git': 'Git', 'i.tarball': '压缩包', 'i.path': '本地路径',
  'i.ph.package': '@scope/cantilune-plugin-name', 'i.ph.git': 'https://github.com/owner/repo#v1.0.0', 'i.ph.tarball': 'https://example.com/plugin-1.0.0.tgz', 'i.ph.path': '~/code/my-plugin',
  'i.help.package0': '从注册表解析。', 'i.help.package': '从注册表解析。最快镜像：{m}（{ms} 毫秒）。', 'i.help.git': '在这台电脑上克隆并构建，未签名。', 'i.help.tarball': '下载并解压，未签名。', 'i.help.path': '链接到你磁盘上的目录，未签名。',
  'i.specLabel': '包名、网址或路径', 'i.specError': '请输入要安装的来源', 'i.resolve': '继续', 'i.resolving': '解析中…', 'i.cancel': '取消',
  'i.err.spec_missing': '请输入要安装的来源', 'i.err.not_found': '找不到该来源，请检查名称或地址。', 'i.err.offline': '你已离线，联网后才能安装插件。', 'i.err.error': 'Host 无法解析该来源。', 'i.err.forbidden': '你的角色无法安装插件。', 'i.err.missing': '当前 Host 不支持安装插件。',
  'i.approveTitle': '批准 {name}', 'i.approveBody': '来自 {pub} 的 {name} {v} 请求以下权限。', 'i.unsigned': '该来源没有签名，只有在你信任其出处时才安装。', 'i.trust': '我信任这个来源', 'i.signed': '已由注册表签名', 'i.size': '{n} KB', 'i.approve': '批准并安装', 'i.back': '上一步',
  'i.progressTitle': '正在安装 {name}', 'i.step.resolve': '解析来源', 'i.step.download': '下载', 'i.step.verify': '校验', 'i.step.build': '构建', 'i.step.activate': '启用',
  'i.doneTitle': '{name} 已安装', 'i.doneBody': '已启用，智能体可以使用了。', 'i.openPlugin': '打开插件', 'i.close': '关闭',
  'i.failedTitle': '安装失败', 'i.failedBody': '构建没有完成，未做任何改动。', 'i.retry': '重试',
  conflictNote: '另一个窗口修改了这个插件。',
})

defineDict('plug', {
  'hero.title': 'Give your agents new abilities', 'hero.body': 'Connect trackers, chat, databases and devices. Every plugin lists what it can access before you approve it.', 'hero.plugins': 'plugins available', 'hero.installed': 'installed',
}, {
  'hero.title': '给你的智能体新的能力', 'hero.body': '接入任务系统、聊天、数据库和设备。每个插件在你批准前都会列出它能访问的内容。', 'hero.plugins': '个可用插件', 'hero.installed': '个已安装',
})
