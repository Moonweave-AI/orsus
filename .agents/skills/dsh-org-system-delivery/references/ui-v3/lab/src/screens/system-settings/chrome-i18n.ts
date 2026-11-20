import { defineDict } from '../../i18n/index.ts'

defineDict('chrome', {
  'title.update': 'Update available', 'title.mandatory': 'Mandatory update', 'title.quit': 'Quit confirmation', 'title.offline': 'Offline indicator', pageTitle: 'Desktop chrome', pageSub: 'Window-level states of the desktop app, shown over a live screen.',
  'u.title': 'Cantilune {v} is ready', 'u.body': 'You are on 0.2.1. This update is about 84 MB.', 'u.notes': 'What is new', 'u.later': 'Later', 'u.download': 'Download and install', 'u.downloading': 'Downloading… {pct}%', 'u.ready': 'Update downloaded', 'u.readyBody': 'Restart Cantilune to finish. Running agents will pause and resume.', 'u.restart': 'Restart now', 'u.restartLater': 'Restart later', 'u.failed': 'The download did not finish', 'u.failedBody': 'Check your connection and try again.', 'u.retry': 'Try again',
  'm.title': 'An update is required', 'm.body': 'Version {v} includes a security fix. Cantilune cannot start until you install it.', 'm.install': 'Update now', 'm.quit': 'Quit', 'm.progress': 'Installing… {pct}%', 'm.done': 'Installed. Restarting…',
  'q.title': 'Quit Cantilune?', 'q.body': '2 agents are still running. They pause when you quit and resume next time.', 'q.draft': 'One unsent draft is kept on this device.', 'q.tray': 'Keep running in the tray', 'q.quit': 'Quit', 'q.cancel': 'Cancel', 'q.remember': 'Do not ask again', 'q.open': 'Show the dialog', 'q.hidden': 'Cantilune keeps running in the tray.',
  'o.title': 'Connection', 'o.online': 'Online', 'o.offline': 'Offline', 'o.reconnecting': 'Reconnecting…', 'o.body': 'When the Host is unreachable, a banner appears over the panel, the sidebar shows an offline dot, and writes are held back with retry.', 'o.goOffline': 'Go offline', 'o.goOnline': 'Back online', 'o.pill': 'Connection state',
  'demo.note': 'Prototype state:', 'demo.state': 'Update state',
}, {
  'title.update': '有可用更新', 'title.mandatory': '强制更新', 'title.quit': '退出确认', 'title.offline': '离线指示', pageTitle: '桌面端窗口', pageSub: '桌面应用的窗口级状态，叠加在真实页面之上展示。',
  'u.title': 'Cantilune {v} 已就绪', 'u.body': '你当前是 0.2.1。此更新约 84 MB。', 'u.notes': '更新内容', 'u.later': '稍后', 'u.download': '下载并安装', 'u.downloading': '下载中… {pct}%', 'u.ready': '更新已下载', 'u.readyBody': '重启 Cantilune 即可完成。运行中的智能体会暂停并在之后继续。', 'u.restart': '立即重启', 'u.restartLater': '稍后重启', 'u.failed': '下载没有完成', 'u.failedBody': '请检查网络后重试。', 'u.retry': '重试',
  'm.title': '需要更新', 'm.body': '版本 {v} 包含安全修复。安装之前 Cantilune 无法启动。', 'm.install': '立即更新', 'm.quit': '退出', 'm.progress': '安装中… {pct}%', 'm.done': '安装完成，正在重启…',
  'q.title': '退出 Cantilune？', 'q.body': '仍有 2 个智能体在运行。退出时它们会暂停，下次打开后继续。', 'q.draft': '有 1 份未发送的草稿，已保存在这台设备上。', 'q.tray': '保留在托盘中运行', 'q.quit': '退出', 'q.cancel': '取消', 'q.remember': '不再询问', 'q.open': '显示对话框', 'q.hidden': 'Cantilune 已在托盘中继续运行。',
  'o.title': '连接状态', 'o.online': '在线', 'o.offline': '离线', 'o.reconnecting': '正在重新连接…', 'o.body': 'Host 无法连接时，面板上方出现横幅，侧边栏显示离线点，写入操作会暂存并可重试。', 'o.goOffline': '切换为离线', 'o.goOnline': '恢复在线', 'o.pill': '连接状态',
  'demo.note': '原型状态：', 'demo.state': '更新状态',
})
